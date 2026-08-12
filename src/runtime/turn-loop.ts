import { AriError, toProviderError, toSessionStoreError } from '../errors.js';

import { absorbSteered, checkpointCompact } from './checkpoint-gate.js';
import { maybeOverflowCompact, postTurnCompact } from './compaction/post-turn.js';
import { addUsage, zeroUsage } from './token-usage.js';

import type { CompactionGovernor } from './compaction/governor.js';
import type { ResolvedTurnConfig } from './config-resolver.js';
import type { EventChannel } from './event-channel.js';
import type { Inbox } from './inbox.js';
import type { StepExecutor } from './step-executor.js';
import type { TranscriptWriter } from './transcript-writer.js';
import type { TokenUsage, TranscriptRecord, TurnResult } from '../types/index.js';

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
  compaction: CompactionGovernor;
  /** Watermark entering the turn (prior step / prior turn). */
  watermark: TokenUsage | undefined;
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
    compaction,
  } = args;
  const maxSteps = resolved.maxSteps ?? DEFAULT_MAX_STEPS;
  let text = '';
  let reasoning = '';
  let usage = zeroUsage();
  let watermark = args.watermark;
  const context = args.contextRecords;
  const base = { sessionId, turnId };
  const compactArgs = () => ({
    compaction,
    turnId,
    channel,
    writer,
    context,
    watermark,
    resolved,
    abortSignal,
  });

  try {
    // D7 exception: compact before the first LLM call only when the prior
    // turn already left us over threshold. `undefined` = no-op or soft-fail
    // → keep the existing watermark.
    watermark = (await maybeOverflowCompact(compactArgs())) ?? watermark;

    for (let stepIndex = 0; stepIndex < maxSteps; stepIndex++) {
      if (abortSignal.aborted) {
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
      // Prompt size of this call — what the threshold check compares.
      watermark = step.usage;

      if (step.aborted === true) {
        return finishHalted(channel, { ...base, text, reasoning, usage });
      }
      if (!step.hadTools) {
        inbox.sealAbsorb();
        const result = finishCompleted(channel, {
          ...base,
          text,
          reasoning,
          usage,
        });
        // Reply is already emitted; compact now so the next turn starts smaller.
        await postTurnCompact(compactArgs());
        return result;
      }
      if (stepIndex === maxSteps - 1) {
        inbox.sealAbsorb();
        const result = finishCompleted(channel, {
          ...base,
          text,
          reasoning,
          usage,
          stopReason: 'max-steps',
        });
        await postTurnCompact(compactArgs());
        return result;
      }

      await absorbSteered({ inbox, turnId, channel, writer, context });
      // Checkpoint: mid-turn compact is ok — the user is already watching tools.
      watermark =
        (await checkpointCompact({ ...compactArgs(), compaction })) ??
        watermark;
    }

    inbox.sealAbsorb();
    const result = finishCompleted(channel, {
      ...base,
      text,
      reasoning,
      usage,
      stopReason: 'max-steps',
    });
    await postTurnCompact(compactArgs());
    return result;
  } catch (error) {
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
