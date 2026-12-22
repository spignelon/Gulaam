import { describe, expect, it } from 'vitest';
import type { ModelProvider, ModelRequest } from '@future-agi/omega-core';
import { scriptedModel } from '@future-agi/omega-core/testing';
import {
  buildGuardedProvider,
  classifyModelFailure,
  createPrBodyModel,
  derivedMaxCalls,
  isBudgetExceeded,
  wireModelId,
  type PrBodyFallbackReason,
  type PrBodyModelConfig,
} from '../src/integrations/models.js';
import {
  buildPrBodyPrompt,
  ensurePrFooter,
  extractPrFacts,
  parsePrFacts,
  renderPrBodyTemplate,
  renderPrTitle,
  type PrFacts,
} from '../src/integrations/prBody.js';

const FACTS: PrFacts = {
  itemId: 'src-a',
  file: 'src/a.ts',
  branch: 'gulaam/harden-src-a',
  killRate: 82.5,
  killed: 33,
  survived: 7,
  timeouts: 0,
  mutationRounds: 1,
  issuesTargeted: 2,
  tirionSessionId: 'sess-9',
  tirionRequests: 14,
};

function config(overrides: Partial<PrBodyModelConfig> = {}): PrBodyModelConfig {
  return {
    omegaModel: 'openrouter:test/model:free',
    openrouterApiKey: 'test-token-placeholder',
    openrouterBaseUrl: 'https://example.invalid/api/v1',
    prBodyLlm: 'on',
    shiftDurationHours: 6.5,
    cycleIntervalMinutes: 30,
    maxItemsPerCycle: 'auto',
    maxParallelItems: 1,
    ...overrides,
  };
}

function request(text: string): ModelRequest {
  return { messages: [{ role: 'user', content: text }] } as unknown as ModelRequest;
}

const PROMPT = buildPrBodyPrompt(FACTS);

async function body(model: ModelProvider, text = PROMPT): Promise<string> {
  const response = await model.generate(request(text));
  return typeof response.content === 'string' ? response.content : '';
}

function collector(): { reasons: PrBodyFallbackReason[]; onFallback: (reason: PrBodyFallbackReason) => void } {
  const reasons: PrBodyFallbackReason[] = [];
  return { reasons, onFallback: (reason) => void reasons.push(reason) };
}

describe('pr body facts', () => {
  it('round-trips the facts through the prompt', () => {
    expect(extractPrFacts(PROMPT)).toEqual(FACTS);
    expect(extractPrFacts('no facts here')).toBeUndefined();
    expect(extractPrFacts('<facts>{not json</facts>')).toBeUndefined();
    expect(extractPrFacts('<facts>{"itemId":1}</facts>')).toBeUndefined();
  });

  it('accepts a null kill-rate and rejects malformed facts', () => {
    expect(parsePrFacts({ ...FACTS, killRate: null })?.killRate).toBeNull();
    expect(parsePrFacts({ ...FACTS, killRate: 'x' })).toBeUndefined();
    expect(parsePrFacts({ ...FACTS, killed: -1 })).toBeUndefined();
    expect(parsePrFacts([])).toBeUndefined();
    expect(parsePrFacts(null)).toBeUndefined();
  });

  it('renders a template that ends with the Tirion-session line', () => {
    const text = renderPrBodyTemplate(FACTS);
    expect(text).toContain('82.5%');
    expect(text.trimEnd().endsWith('Tirion-session: sess-9')).toBe(true);
    expect(renderPrBodyTemplate({ ...FACTS, killRate: null })).toContain('not measured');
    expect(renderPrTitle(FACTS)).toBe('test: harden src/a.ts');
  });

  it('adds the footer once and never alters the model text', () => {
    const once = ensurePrFooter('  Model words.  ', FACTS);
    expect(once).toBe('Model words.\n\nTirion-session: sess-9');
    expect(ensurePrFooter(once, FACTS)).toBe(once);
  });
});

describe('createPrBodyModel', () => {
  it('uses the model when allowed and keeps its words', async () => {
    const physical = scriptedModel({ id: 'p', turns: ['Model-written body.'] });
    const model = createPrBodyModel({ config: config(), physical });
    expect(await body(model)).toBe('Model-written body.');
    expect(physical.calls).toBe(1);
  });

  it('PR_BODY_LLM=off always uses the template and never calls the model', async () => {
    const physical = scriptedModel({ id: 'p', turns: ['unused'] });
    const { reasons, onFallback } = collector();
    const model = createPrBodyModel({ config: config({ prBodyLlm: 'off' }), physical, onFallback });
    expect(await body(model)).toBe(renderPrBodyTemplate(FACTS));
    expect(reasons).toEqual(['llm-off']);
    expect(physical.calls).toBe(0);
  });

  it('auto uses the LLM only when the caller says the quota allows it', async () => {
    const physical = scriptedModel({ id: 'p', turns: ['LLM body'] });
    const { reasons, onFallback } = collector();
    const denied = createPrBodyModel({ config: config({ prBodyLlm: 'auto' }), physical, onFallback });
    expect(await body(denied)).toBe(renderPrBodyTemplate(FACTS));
    const unset = createPrBodyModel({ config: config({ prBodyLlm: 'auto' }), physical, quotaAllows: () => false, onFallback });
    expect(await body(unset)).toBe(renderPrBodyTemplate(FACTS));
    expect(reasons).toEqual(['quota-too-low', 'quota-too-low']);
    const allowed = createPrBodyModel({ config: config({ prBodyLlm: 'auto' }), physical, quotaAllows: async () => true });
    expect(await body(allowed)).toBe('LLM body');
  });

  it('falls back without a key when no physical provider is injected', async () => {
    const { reasons, onFallback } = collector();
    const model = createPrBodyModel({ config: config({ openrouterApiKey: '' }), onFallback });
    expect(await body(model)).toBe(renderPrBodyTemplate(FACTS));
    expect(reasons).toEqual(['no-api-key']);
  });

  it('a request without facts never reaches the model', async () => {
    const physical = scriptedModel({ id: 'p', turns: ['unused'] });
    const { reasons, onFallback } = collector();
    const model = createPrBodyModel({ config: config(), physical, onFallback });
    expect(await body(model, 'No pull request is needed')).toContain('Gulaam test-hardening pull request');
    expect(reasons).toEqual(['no-facts']);
    expect(physical.calls).toBe(0);
  });

  it('falls back to the template when the call budget is spent', async () => {
    const physical = scriptedModel({ id: 'p', turns: ['one', 'two'] });
    const { reasons, onFallback } = collector();
    const model = createPrBodyModel({ config: config(), physical, maxCalls: 1, maxRetries: 0, onFallback });
    expect(await body(model)).toBe('one');
    expect(await body(model)).toBe(renderPrBodyTemplate(FACTS));
    expect(reasons).toEqual(['budget-exceeded']);
    expect(physical.calls).toBe(1);
  });

  it('falls back on a 429 that outlasts the retries, and on any other provider error', async () => {
    const rateLimited = Object.assign(new Error('Too Many Requests'), { status: 429 });
    const { reasons, onFallback } = collector();
    const limited = createPrBodyModel({
      config: config(),
      physical: scriptedModel({ id: 'p', turns: [rateLimited, rateLimited] }),
      maxRetries: 0,
      onFallback,
    });
    expect(await body(limited)).toBe(renderPrBodyTemplate(FACTS));
    const broken = createPrBodyModel({
      config: config(),
      physical: scriptedModel({ id: 'p', turns: [new Error('boom')] }),
      maxRetries: 0,
      onFallback,
    });
    expect(await body(broken)).toBe(renderPrBodyTemplate(FACTS));
    expect(reasons).toEqual(['rate-limited', 'provider-error']);
  });

  it('falls back on an empty answer and on a refusal', async () => {
    const { reasons, onFallback } = collector();
    const empty = createPrBodyModel({ config: config(), physical: scriptedModel({ id: 'p', turns: ['   '] }), onFallback });
    expect(await body(empty)).toBe(renderPrBodyTemplate(FACTS));
    const declined = createPrBodyModel({
      config: config(),
      physical: scriptedModel({
        id: 'p',
        turns: [{ content: 'I cannot help with that.', decline: { kind: 'classifier_refusal', providerReason: 'refusal' } }],
      }),
      onFallback,
    });
    expect(await body(declined)).toBe(renderPrBodyTemplate(FACTS));
    expect(reasons).toEqual(['refusal', 'refusal']);
  });

  it('builds the real OpenRouter provider lazily from config', async () => {
    const { reasons, onFallback } = collector();
    // The unreachable base URL makes the call fail; the model must still return the template.
    const model = createPrBodyModel({ config: config({ openrouterBaseUrl: 'http://127.0.0.1:9/v1' }), maxRetries: 0, onFallback });
    expect(await body(model)).toBe(renderPrBodyTemplate(FACTS));
    expect(reasons).toEqual(['provider-error']);
  });
});

describe('model helpers', () => {
  it('maps OMEGA_MODEL to the wire id', () => {
    expect(wireModelId('openrouter:openrouter/free')).toBe('openrouter/free');
    expect(wireModelId('plain-model')).toBe('plain-model');
  });

  it('derives the safety-net call count from the shift, never a fixed number', () => {
    expect(derivedMaxCalls(config(), 2)).toBe(13 * 3);
    expect(derivedMaxCalls(config({ shiftDurationHours: 1 }), 0)).toBe(2);
  });

  it('classifies failures', () => {
    expect(isBudgetExceeded(new Error('Live call budget: "x" may make at most 1 model call(s); refusing call 2.'))).toBe(true);
    expect(isBudgetExceeded('Live call budget')).toBe(false);
    expect(classifyModelFailure(Object.assign(new Error('x'), { status: 429 }))).toBe('rate-limited');
    expect(classifyModelFailure(new Error('x'))).toBe('provider-error');
  });

  it('wraps the budget before the retrying provider', () => {
    const guarded = buildGuardedProvider(scriptedModel({ id: 'p', turns: ['x'] }), 1, 1);
    expect(guarded.id).toBe('p');
  });
});
