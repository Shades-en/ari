import { AriError, describeError } from '../errors.js';

import { addUsage, zeroUsage } from './token-usage.js';

import type { ToolRegistry } from '../tools/registry.js';
import type {
  SessionConfig,
  TranscriptRecord,
  TurnResult,
} from '../types.js';
import type { EventChannel } from './event-channel.js';
import type { StepExecutor } from './step-executor.js';
import type { TranscriptWriter } from './transcript-writer.js';

const DEFAULT_MAX_STEPS = 25;

/** Drive steps until completed, halted, max-steps, or error. */
export async function runTurnLoop(args: {
  sessionId: string;
  turnId: string;
  channel: EventChannel;
  writer: TranscriptWriter;
  contextRecords: TranscriptRecord[];
  effectiveSessionConfig: SessionConfig;
  abortSignal: AbortSignal;
  steps: StepExecutor;
  tools: ToolRegistry;
}): Promise<TurnResult> {
  const {
    sessionId,
    turnId,
    channel,
    writer,
    effectiveSessionConfig,
    abortSignal,
    steps,
    tools,
  } = args;
  const maxSteps = effectiveSessionConfig.maxSteps ?? DEFAULT_MAX_STEPS;
  const providerTools = tools.toProviderTools();
  let text = '';
  let reasoning = '';
  let usage = zeroUsage();
  const context = [...args.contextRecords];
  const base = { sessionId, turnId };

  try {
    for (let stepIndex = 0; stepIndex < maxSteps; stepIndex++) {
      if (abortSignal.aborted) {
        return finishHalted(channel, { ...base, text, reasoning, usage });
      }

      const step = await steps.run(
        turnId,
        channel,
        writer,
        context,
        effectiveSessionConfig,
        providerTools,
        sessionId,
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
        return finishCompleted(channel, { ...base, text, reasoning, usage });
      }
      if (stepIndex === maxSteps - 1) {
        return finishCompleted(channel, {
          ...base,
          text,
          reasoning,
          usage,
          stopReason: 'max-steps',
        });
      }
    }

    return finishCompleted(channel, {
      ...base,
      text,
      reasoning,
      usage,
      stopReason: 'max-steps',
    });
  } catch (error) {
    const ariError =
      error instanceof AriError
        ? error
        : new AriError('provider-failure', describeError(error), {
            cause: error,
          });
    await writer.settle().catch(() => undefined);
    channel.emit({
      type: 'error',
      turnId,
      code: ariError.code,
      message: ariError.message,
    });
    channel.close();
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
  channel.close();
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
  channel.close();
  return full;
}
