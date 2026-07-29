import { randomUUID } from 'node:crypto';

import { AriError, describeError } from '../errors.js';
import { ProviderGateway } from '../provider/gateway.js';
import { resolveDefaultModel } from '../provider/resolve-model.js';
import { ToolRegistry } from '../tools/registry.js';

import { EventChannel } from './event-channel.js';
import { StepExecutor } from './step-executor.js';
import { addUsage, zeroUsage } from './token-usage.js';
import { toUserRecord } from './transcript-records.js';
import { TranscriptWriter } from './transcript-writer.js';

import type { RuntimeConfig } from './runtime-config.js';
import type { SessionStore } from '../store/types.js';
import type {
  SessionConfig,
  TranscriptRecord,
  TurnHandle,
  TurnResult,
  UserMessageInput,
} from '../types.js';

const DEFAULT_MAX_STEPS = 25;

/**
 * Agent-scoped loop entry (D28): store, provider gateway, tools, defaults,
 * and the turn loop. Builds registries/defaults from {@link RuntimeConfig} at
 * construction; session selections merge in on `start()` (D14). Gateway lives
 * here so StepExecutor and later CompactionStrategy share one AI SDK seam.
 */
export class Runtime {
  /** Held for StepExecutor today; CompactionStrategy will share it (#19). */
  private readonly gateway: ProviderGateway;
  private readonly tools: ToolRegistry;
  private readonly defaults: SessionConfig;
  private readonly steps: StepExecutor;

  constructor(
    private readonly store: SessionStore,
    config: RuntimeConfig,
  ) {
    this.tools = new ToolRegistry(config.tools ?? {});
    this.defaults = {
      model: config.defaultModel,
      ...(config.instructions !== undefined
        ? { instructions: config.instructions }
        : {}),
      ...(config.maxSteps !== undefined ? { maxSteps: config.maxSteps } : {}),
    };
    this.gateway = new ProviderGateway(
      resolveDefaultModel(config.models, config.defaultModel),
    );
    this.steps = new StepExecutor(this.gateway, this.tools);
  }

  /**
   * Start a turn. Emits turn-started and returns the handle synchronously
   * (session.run resolves then, D27); steps continue asynchronously.
   */
  start(
    sessionId: string,
    records: TranscriptRecord[],
    message: UserMessageInput,
    sessionConfig: SessionConfig = {},
  ): TurnHandle {
    const turnId = randomUUID();
    const channel = new EventChannel();
    const writer = new TranscriptWriter(this.store, sessionId);
    // Effective session config = agent defaults ◃ session selections (D14).
    const effectiveSessionConfig: SessionConfig = {
      ...this.defaults,
      ...sessionConfig,
    };
    const abort = new AbortController();

    const userRecord = toUserRecord(message, turnId);
    channel.emit({ type: 'turn-started', sessionId, turnId });
    writer.beginUserPersist(userRecord);

    const result = this.runTurn(
      sessionId,
      turnId,
      channel,
      writer,
      [...records, userRecord],
      effectiveSessionConfig,
      abort.signal,
    );
    result.catch(() => undefined);

    return { turnId, events: channel.events, result };
  }

  private async runTurn(
    sessionId: string,
    turnId: string,
    channel: EventChannel,
    writer: TranscriptWriter,
    contextRecords: TranscriptRecord[],
    effectiveSessionConfig: SessionConfig,
    abortSignal: AbortSignal,
  ): Promise<TurnResult> {
    const maxSteps = effectiveSessionConfig.maxSteps ?? DEFAULT_MAX_STEPS;
    const providerTools = this.tools.toProviderTools();
    let text = '';
    let reasoning = '';
    let usage = zeroUsage();
    const context = [...contextRecords];

    try {
      for (let stepIndex = 0; stepIndex < maxSteps; stepIndex++) {
        const step = await this.steps.run(
          turnId,
          channel,
          writer,
          context,
          effectiveSessionConfig,
          providerTools,
          { sessionId, turnId, abortSignal },
          stepIndex,
        );
        text = step.text;
        if (step.reasoning !== '') reasoning = step.reasoning;
        usage = addUsage(usage, step.usage);

        if (!step.hadTools) {
          return finish(channel, {
            sessionId,
            turnId,
            outcome: 'completed',
            text,
            reasoning,
            usage,
          });
        }
        if (stepIndex === maxSteps - 1) {
          return finish(channel, {
            sessionId,
            turnId,
            outcome: 'completed',
            text,
            reasoning,
            usage,
            stopReason: 'max-steps',
          });
        }
      }

      return finish(channel, {
        sessionId,
        turnId,
        outcome: 'completed',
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
}

function finish(channel: EventChannel, result: TurnResult): TurnResult {
  channel.emit({
    type: 'turn-finished',
    turnId: result.turnId,
    outcome: 'completed',
    usage: result.usage,
    ...(result.stopReason !== undefined
      ? { stopReason: result.stopReason }
      : {}),
  });
  channel.close();
  return result;
}
