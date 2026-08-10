import { AriError, toProviderError, toSessionStoreError } from '../errors.js';

import { absorbSteered } from './checkpoint-gate.js';
import { addUsage, zeroUsage } from './token-usage.js';

import type { ResolvedTurnConfig } from './config-resolver.js';
import type { EventChannel } from './event-channel.js';
import type { Inbox } from './inbox.js';
import type { StepExecutor } from './step-executor.js';
import type { TranscriptWriter } from './transcript-writer.js';
import type { TranscriptRecord, TurnResult } from '../types.js';

const DEFAULT_MAX_STEPS = 25;

/** Drive steps until completed, halted, max-steps, or error. */
export async function runTurnLoop(args: {
  sessionId: string;
  turnId: string;
  channel: EventChannel;
  writer: TranscriptWriter;
  contextRecords: TranscriptRecord[];
  resolved: ResolvedTurnConfig;
  metadata: Record<string, unknown>;
  abortSignal: AbortSignal;
  steps: StepExecutor;
  inbox: Inbox;
}): Promise<TurnResult> {
  const {
    sessionId,
    turnId,
    channel,
    writer,
    resolved,
    metadata,
    abortSignal,
    steps,
    inbox,
  } = args;
  const maxSteps = resolved.maxSteps ?? DEFAULT_MAX_STEPS;
  let text = '';
  let reasoning = '';
  let usage = zeroUsage();
  const context = args.contextRecords;
  const base = { sessionId, turnId };

  try {
    for (let stepIndex = 0; stepIndex < maxSteps; stepIndex++) {
      if (abortSignal.aborted) {
        // No appendInterrupted on this path — still wait for the concurrent user write.
        await writer.settle();
        return finishHalted(channel, { ...base, text, reasoning, usage });
      }

      const step = await steps.run(
        turnId,
        channel,
        writer,
        context,
        resolved,
        sessionId,
        metadata,
        abortSignal,
        stepIndex,
      );
      text = step.text;
      if (step.reasoning !== '') reasoning = step.reasoning;
      usage = addUsage(usage, step.usage);

      if (step.aborted === true) {
        return finishHalted(channel, { ...base, text, reasoning, usage });
      }
      if (!step.hadTools) {
        // No further checkpoint — late steers become queued (issue #16).
        inbox.sealAbsorb();
        return finishCompleted(channel, { ...base, text, reasoning, usage });
      }
      if (stepIndex === maxSteps - 1) {
        inbox.sealAbsorb();
        return finishCompleted(channel, {
          ...base,
          text,
          reasoning,
          usage,
          stopReason: 'max-steps',
        });
      }

      // Checkpoint: absorb steered messages before the next model call (D2/D4).
      await absorbSteered({ inbox, turnId, channel, writer, context });
    }

    inbox.sealAbsorb();
    return finishCompleted(channel, {
      ...base,
      text,
      reasoning,
      usage,
      stopReason: 'max-steps',
    });
  } catch (error) {
    // Preserve typed AriErrors (ProviderError, SessionStoreError, …);
    // unknown failures are provider-shaped (D16.2). Store settle failure
    // wins — fail fast over a retryable-looking ProviderError (D16.3).
    let ariError =
      error instanceof AriError ? error : toProviderError(error);
    try {
      await writer.settle();
    } catch (storeError) {
      ariError =
        storeError instanceof AriError
          ? storeError
          : toSessionStoreError(storeError);
    }
    channel.emit({
      type: 'error',
      turnId,
      code: ariError.code,
      message: ariError.message,
    });
    throw ariError;
  }
}

function finishCompleted(
  channel: EventChannel,
  result: Omit<TurnResult, 'outcome'> & { stopReason?: 'max-steps' },
): TurnResult {
  const full: TurnResult = { ...result, outcome: 'completed' };
  channel.emit({
    type: 'turn-finished',
    turnId: full.turnId,
    outcome: 'completed',
    usage: full.usage,
    ...(full.stopReason !== undefined ? { stopReason: full.stopReason } : {}),
  });
  // Channel stays open until Idle — DrainQueue may start another turn (D22).
  return full;
}

function finishHalted(
  channel: EventChannel,
  result: Omit<TurnResult, 'outcome'>,
): TurnResult {
  const full: TurnResult = { ...result, outcome: 'halted' };
  channel.emit({
    type: 'turn-halted',
    turnId: full.turnId,
    usage: full.usage,
  });
  return full;
}
