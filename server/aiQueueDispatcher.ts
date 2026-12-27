import { AsyncLocalStorage } from "node:async_hooks";
import type { AiArtifactType } from "../drizzle/schema";
import {
  drainQueuedAiJobsBounded,
  processQueuedAiJobByPublicId,
  triggerAiJobWorkerDrain,
} from "./aiJobWorker";

/**
 * Queue payload contains ONLY job identifiers—never transcripts, prompts, or secrets.
 */
export interface AiJobQueueMessage {
  jobPublicId: string;
  videoPublicId: string;
  artifactType: AiArtifactType;
}

export interface AiJobQueueBinding {
  send(message: AiJobQueueMessage): Promise<void>;
  sendBatch(messages: Array<{ body: AiJobQueueMessage }>): Promise<void>;
}

export interface QueueBatchMessageLike<T> {
  body: T;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface AiJobDispatcher {
  dispatch(jobs: readonly AiJobQueueMessage[]): Promise<void>;
}

const scopedAiJobDispatcher = new AsyncLocalStorage<AiJobDispatcher>();

export function runWithAiJobDispatcher<T>(dispatcher: AiJobDispatcher, fn: () => T): T {
  return scopedAiJobDispatcher.run(dispatcher, fn);
}

export async function dispatchEnqueuedAiJobs(
  jobs: readonly AiJobQueueMessage[]
): Promise<void> {
  if (jobs.length === 0) return;
  const scoped = scopedAiJobDispatcher.getStore();
  if (scoped) {
    await scoped.dispatch(jobs);
    return;
  }
  triggerAiJobWorkerDrain();
}

export function createWorkerAiJobDispatcher(options: {
  queue?: AiJobQueueBinding;
  waitUntil?: (promise: Promise<unknown>) => void;
}): AiJobDispatcher {
  return {
    async dispatch(jobs) {
      if (jobs.length === 0) return;

      if (options.queue) {
        try {
          if (jobs.length === 1) {
            await options.queue.send(jobs[0]!);
          } else {
            await options.queue.sendBatch(jobs.map((body) => ({ body })));
          }
          return;
        } catch (err) {
          console.warn(
            "[AiQueue] Queue send failed; job remains safely persisted in D1 for fallback/cron recovery:",
            err instanceof Error ? err.message : "unknown error"
          );
        }
      }

      // Workers Free fallback (no Queues binding): process bounded work in waitUntil,
      // leaving unreached queued items durably persisted in D1 for Cron pickup.
      if (options.waitUntil) {
        options.waitUntil(
          drainQueuedAiJobsBounded(jobs.length).catch((err) => {
            console.error("[AiWorkerFallback] Bounded drain failed:", err);
          })
        );
      }
    },
  };
}

export async function consumeAiJobQueueBatch(
  messages: readonly QueueBatchMessageLike<unknown>[]
): Promise<{
  acked: number;
  retried: number;
  outcomes: Array<{ jobPublicId: string; status: string }>;
}> {
  let acked = 0;
  let retried = 0;
  const outcomes: Array<{ jobPublicId: string; status: string }> = [];

  for (const msg of messages) {
    const body = msg.body as Partial<AiJobQueueMessage> | null;
    if (!body || typeof body.jobPublicId !== "string" || !body.jobPublicId) {
      msg.ack();
      acked += 1;
      outcomes.push({ jobPublicId: "invalid", status: "acked_invalid" });
      continue;
    }

    try {
      const res = await processQueuedAiJobByPublicId(body.jobPublicId);
      if (res.outcome === "requeued") {
        msg.retry({ delaySeconds: 10 });
        retried += 1;
        outcomes.push({ jobPublicId: body.jobPublicId, status: "retried" });
      } else {
        // completed, cancelled (consent revoked/transcript replaced), failed (max attempts),
        // or not processed (already claimed/cancelled) -> ack cleanly so job does not loop.
        msg.ack();
        acked += 1;
        outcomes.push({
          jobPublicId: body.jobPublicId,
          status: res.outcome ?? "acked_noop",
        });
      }
    } catch (err) {
      console.error("[AiQueueConsumer] Unexpected error processing job:", err);
      msg.retry({ delaySeconds: 15 });
      retried += 1;
      outcomes.push({ jobPublicId: body.jobPublicId, status: "retried_error" });
    }
  }

  return { acked, retried, outcomes };
}
