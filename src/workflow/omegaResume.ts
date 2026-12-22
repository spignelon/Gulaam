import { randomUUID } from 'crypto';
import {
  WORKFLOW_CHECKPOINT_RUNNING_METADATA_KEY,
  type WorkflowRunRecord,
  type WorkflowRunStore,
} from '@future-agi/omega-core';

/**
 * Resuming a workflow thread whose last run FAILED, from its last checkpoint.
 *
 * Omega 1.9.0 has no public "resume after failure" API for a thread. What it has, and why it does not fit:
 * - `app.runWorkflow(..., { threadId, checkpointer })` continues a thread only when the newest run is `waiting`, or is
 *   `failed` and still carries the "running" marker that the checkpointer writes between rounds (it exists so a run
 *   whose process was killed mid-way can be taken over). A run that failed because a step threw has no marker, so
 *   `runWorkflow` starts that thread over from its first node.
 * - `app.resumeWorkflow(...)` and `AgentWorkflowRunner.resume(...)` (framework.d.ts, workflow.d.ts) do re-run a failed
 *   checkpoint's failed nodes, but they sit outside the thread store: the result has a fresh run id, and nothing writes
 *   it back to the stored thread. Gulaam would then have two sources of truth for one item.
 *
 * So this module does, on purpose and in one place, what Omega itself does for a killed process: it sets the checkpointer's
 * running marker on the failed record. The key is `WORKFLOW_CHECKPOINT_RUNNING_METADATA_KEY` ("workflowCheckpointRunning"),
 * which IS exported, from the omega-core root (dist/index.d.ts, declared in dist/workflow-thread-checkpointer.d.ts as
 * "Metadata key of the marker a record carries while its run is between rounds; the value is the writer's token").
 * Only the constant is public: that a writer outside the checkpointer may set it is not documented, which is why
 * tests/omegaResume.test.ts pins the constant and the behaviour. If either changes on an upgrade, that test fails first.
 */
export const RESUME_MARKER_KEY: string = WORKFLOW_CHECKPOINT_RUNNING_METADATA_KEY;

/**
 * Marks the newest failed run of an item's thread so the next `runWorkflow` on the thread continues from its last
 * checkpoint, re-running only the step that failed. Does nothing for a run that did not fail or is already marked.
 * Returns whether the record was changed.
 */
export async function markFailedRunResumable(
  store: Pick<WorkflowRunStore, 'saveIf'>,
  record: WorkflowRunRecord,
): Promise<boolean> {
  const marked = record.metadata?.[RESUME_MARKER_KEY] !== undefined;
  if (record.run.status !== 'failed' || marked || store.saveIf === undefined) {
    return false;
  }
  const saved = await store.saveIf(record.id, (current) =>
    current === undefined
      ? undefined
      : {
          workflow: current.workflow,
          input: current.input,
          run: current.run,
          streamEvents: current.streamEvents,
          createdAt: current.createdAt,
          metadata: { ...current.metadata, [RESUME_MARKER_KEY]: randomUUID() },
        },
  );
  return saved !== undefined;
}
