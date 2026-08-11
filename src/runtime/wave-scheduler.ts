import type { ToolCallRequest } from './tool-invoker.js';
import type { ToolEffect } from '../types/index.js';

/** One tool call annotated with its scheduling effect (D9). */
export interface ScheduledCall extends ToolCallRequest {
  effect: ToolEffect;
}

/** A parallel batch of tool calls — all reads, or a single write/destructive. */
export interface Wave {
  calls: ScheduledCall[];
}

/**
 * Groups model-requested tool calls into Waves by effect (D9): consecutive
 * `read`s share a wave; each `write`/`destructive` is a barrier alone.
 */
export class WaveScheduler {
  schedule(
    calls: ToolCallRequest[],
    effectOf: (toolName: string) => ToolEffect,
  ): Wave[] {
    const waves: Wave[] = [];
    let reads: ScheduledCall[] = [];

    const flushReads = () => {
      if (reads.length === 0) return;
      waves.push({ calls: reads });
      reads = [];
    };

    for (const call of calls) {
      const effect = effectOf(call.toolName);
      const scheduled: ScheduledCall = { ...call, effect };
      if (effect === 'read') {
        reads.push(scheduled);
        continue;
      }
      flushReads();
      waves.push({ calls: [scheduled] });
    }
    flushReads();
    return waves;
  }
}

/**
 * Enforces D9 invariants on any schedule: each call exactly once, only-reads
 * parallel, write/destructive order preserved as single-call barriers.
 */
export class WaveValidator {
  assertValid(calls: ToolCallRequest[], waves: Wave[]): void {
    const scheduled = waves.flatMap((wave) => wave.calls);
    if (scheduled.length !== calls.length) {
      throw new Error(
        `Wave plan must include each call exactly once (got ${String(scheduled.length)}, expected ${String(calls.length)})`,
      );
    }

    for (let i = 0; i < calls.length; i++) {
      const want = calls[i];
      const got = scheduled[i];
      if (
        got?.toolCallId !== want?.toolCallId ||
        got?.toolName !== want?.toolName
      ) {
        throw new Error('Wave plan must include each call exactly once in order');
      }
    }

    for (const wave of waves) {
      if (wave.calls.length === 0) {
        throw new Error('Wave must not be empty');
      }
      if (wave.calls.length === 1) continue;
      if (!wave.calls.every((call) => call.effect === 'read')) {
        throw new Error('Only-reads may run in parallel within a wave');
      }
    }
  }
}
