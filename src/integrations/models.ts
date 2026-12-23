import {
  chatCompletionsModel,
  createRetryingModelProvider,
  modelErrorHttpStatus,
  type Message,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
} from '@future-agi/omega-core';
// The only call-budget primitive Omega 1.9.0 exports (not in the omega-core root, /framework or omega-sdk); it wraps the provider in production on purpose.
import { withCallBudget } from '@future-agi/omega-core/testing';
import { plannedItems, type GulaamConfig } from '../config.js';
import { extractPrFacts, findUnsupportedClaim, GENERIC_PR_BODY, renderPrBodyTemplate, type PrFacts } from './prBody.js';

/** The id the PR-body agent names in `model`. */
export const PR_BODY_PROVIDER_ID = 'gulaam-pr-body';
const OPENROUTER_PREFIX = 'openrouter:';
const BUDGET_MESSAGE_PREFIX = 'Live call budget';
const DEFAULT_MAX_RETRIES = 2;

export type PrBodyFallbackReason =
  | 'no-facts'
  | 'llm-off'
  | 'quota-too-low'
  | 'no-api-key'
  | 'budget-exceeded'
  | 'rate-limited'
  | 'refusal'
  | 'unsupported-claim'
  | 'provider-error';

export type PrBodyModelConfig = Pick<
  GulaamConfig,
  | 'omegaModel'
  | 'openrouterApiKey'
  | 'openrouterBaseUrl'
  | 'prBodyLlm'
  | 'shiftDurationHours'
  | 'cycleIntervalMinutes'
  | 'maxItemsPerCycle'
  | 'maxParallelItems'
>;

export interface PrBodyModelOptions {
  config: PrBodyModelConfig;
  /** PR_BODY_LLM=auto uses the LLM only while this says the quota covers it. Absent means "no". */
  quotaAllows?: () => boolean | Promise<boolean>;
  /** Replaces the physical OpenRouter provider (tests use scriptedModel). Still wrapped budget-then-retry. */
  physical?: ModelProvider;
  /** Retries of transient transport failures (429, 5xx). Default 2. */
  maxRetries?: number;
  /** Safety-net call count. Default: plannedItems(config) x (maxRetries + 1), i.e. derived, never fixed. */
  maxCalls?: number;
  /** Told every time the template is used instead of the model, with why. */
  onFallback?: (reason: PrBodyFallbackReason, detail: string) => void;
}

/** Maps OMEGA_MODEL (`openrouter:<id>` or a bare id) to the id sent on the wire. */
export function wireModelId(omegaModel: string): string {
  return omegaModel.startsWith(OPENROUTER_PREFIX) ? omegaModel.slice(OPENROUTER_PREFIX.length) : omegaModel;
}

export function derivedMaxCalls(config: PrBodyModelConfig, maxRetries: number): number {
  return plannedItems(config) * (maxRetries + 1);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Budget exhaustion is recognised by its message: withCallBudget throws a plain Error. */
export function isBudgetExceeded(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith(BUDGET_MESSAGE_PREFIX);
}

export function classifyModelFailure(error: unknown): PrBodyFallbackReason {
  if (isBudgetExceeded(error)) {
    return 'budget-exceeded';
  }
  return modelErrorHttpStatus(error) === 429 ? 'rate-limited' : 'provider-error';
}

/**
 * Physical provider, then withCallBudget, then createRetryingModelProvider, in that order. The reverse order
 * throws at construction because the budget would count logical calls instead of each attempt.
 */
export function buildGuardedProvider(physical: ModelProvider, maxCalls: number, maxRetries: number): ModelProvider {
  const budgeted = withCallBudget(physical, { maxCalls, label: PR_BODY_PROVIDER_ID });
  return createRetryingModelProvider(budgeted, { maxRetries });
}

function physicalProvider(config: PrBodyModelConfig): ModelProvider {
  return chatCompletionsModel({
    id: PR_BODY_PROVIDER_ID,
    model: wireModelId(config.omegaModel),
    baseUrl: config.openrouterBaseUrl,
    apiKey: config.openrouterApiKey,
    retry: false,
  });
}

function lastUserText(messages: readonly Message[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'user') {
      return typeof message.content === 'string' ? message.content : JSON.stringify(message.content);
    }
  }
  return '';
}

function templateResponse(facts: PrFacts | undefined): ModelResponse {
  return { content: facts === undefined ? GENERIC_PR_BODY : renderPrBodyTemplate(facts) };
}

function textOf(response: ModelResponse): string {
  return typeof response.content === 'string' ? response.content : JSON.stringify(response.content);
}

function hasText(response: ModelResponse): boolean {
  return typeof response.content === 'string' ? response.content.trim() !== '' : response.content.length > 0;
}

/**
 * The PR-body model. It never throws: PR_BODY_LLM=off, a quota that does not allow it, a missing key, a spent
 * call budget, a refusal, a 429 that outlasts the retries and any other provider error all return the deterministic
 * template built from the facts block in the request. A request with no facts block (an item that was quarantined
 * or refused before a PR was needed) never reaches the model at all.
 */
export function createPrBodyModel(options: PrBodyModelOptions): ModelProvider {
  const { config, quotaAllows, onFallback } = options;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  let guarded: ModelProvider | undefined;

  function fallback(facts: PrFacts | undefined, reason: PrBodyFallbackReason, detail: string): ModelResponse {
    onFallback?.(reason, detail);
    return templateResponse(facts);
  }

  async function disabledReason(): Promise<PrBodyFallbackReason | undefined> {
    if (config.prBodyLlm === 'off') {
      return 'llm-off';
    }
    if (config.prBodyLlm === 'auto' && !(await (quotaAllows?.() ?? false))) {
      return 'quota-too-low';
    }
    return options.physical === undefined && config.openrouterApiKey === '' ? 'no-api-key' : undefined;
  }

  function provider(): ModelProvider {
    guarded ??= buildGuardedProvider(
      options.physical ?? physicalProvider(config),
      options.maxCalls ?? derivedMaxCalls(config, maxRetries),
      maxRetries,
    );
    return guarded;
  }

  async function generate(request: ModelRequest): Promise<ModelResponse> {
    const facts = extractPrFacts(lastUserText(request.messages));
    if (facts === undefined) {
      return fallback(undefined, 'no-facts', 'the request carries no facts block');
    }
    const disabled = await disabledReason();
    if (disabled !== undefined) {
      return fallback(facts, disabled, disabled);
    }
    try {
      const response = await provider().generate(request);
      if (response.decline !== undefined || !hasText(response)) {
        return fallback(facts, 'refusal', 'the model declined or returned no text');
      }
      const claim = findUnsupportedClaim(textOf(response));
      return claim === undefined ? response : fallback(facts, 'unsupported-claim', claim);
    } catch (error) {
      return fallback(facts, classifyModelFailure(error), describe(error));
    }
  }

  return { id: PR_BODY_PROVIDER_ID, supports: ['text'], generate };
}
