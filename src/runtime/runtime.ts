import { randomUUID } from 'node:crypto';

import { AriError } from '../errors.js';

import { EventChannel } from './event-channel.js';
import { TranscriptWriter } from './transcript-writer.js';

import type { ProviderGateway } from '../provider/gateway.js';
import type { SessionStore } from '../store/types.js';
import type {
  MessagePart,
  SessionConfig,
  TranscriptMessage,
  TranscriptRecord,
  TurnHandle,
  TurnResult,
  UserMessageInput,
} from '../types.js';

/**
 * Agent-scoped loop entry (D28): holds store, provider, agent defaults, and
 * runs the turn. Effective config = session meta over defaults (D14 skeleton;
 * turn-level override arrives with run(msg, config)). Session stays a thin
 * bind — not tools/hooks/models.
 */
export class Runtime {
  constructor(
    private readonly store: SessionStore,
    private readonly gateway: ProviderGateway,
    private readonly defaults: SessionConfig = {},
  ) {}

  /**
   * Start a turn for a loaded session transcript. Emits turn-started and
   * returns the handle synchronously (session.run resolves then, D27); the
   * step continues asynchronously.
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
    const config: SessionConfig = { ...this.defaults, ...sessionConfig };

    const userRecord = toUserRecord(message, turnId);
    const contextRecords = [...records, userRecord];

    channel.emit({ type: 'turn-started', sessionId, turnId });
    writer.beginUserPersist(userRecord);

    const result = this.runStep(
      sessionId,
      turnId,
      channel,
      writer,
      contextRecords,
      config,
    );
    // `result` must reject for await-ers, but an ignored rejection must never
    // crash the process (handle invariant, class-diagram.md).
    result.catch(() => undefined);

    return { turnId, events: channel.events, result };
  }

  private async runStep(
    sessionId: string,
    turnId: string,
    channel: EventChannel,
    writer: TranscriptWriter,
    contextRecords: TranscriptRecord[],
    config: SessionConfig,
  ): Promise<TurnResult> {
    try {
      const outcome = await this.gateway.streamStep(
        {
          records: contextRecords,
          ...(config.instructions !== undefined
            ? { instructions: config.instructions }
            : {}),
        },
        {
          text: (delta) => {
            channel.emit({ type: 'text-delta', turnId, delta });
          },
          reasoning: (delta) => {
            channel.emit({ type: 'reasoning-delta', turnId, delta });
          },
        },
      );

      const parts: MessagePart[] = [];
      if (outcome.reasoning !== '') {
        parts.push({ type: 'reasoning', text: outcome.reasoning });
      }
      parts.push({ type: 'text', text: outcome.text });

      const assistantRecord: TranscriptMessage = {
        kind: 'message',
        id: randomUUID(),
        turnId,
        at: new Date().toISOString(),
        role: 'assistant',
        parts,
      };
      await writer.appendStep([assistantRecord], outcome.usage);

      channel.emit({
        type: 'step-finished',
        turnId,
        stepIndex: 0,
        usage: outcome.usage,
      });
      channel.emit({
        type: 'turn-finished',
        turnId,
        outcome: 'completed',
        usage: outcome.usage,
      });
      channel.close();

      return {
        sessionId,
        turnId,
        outcome: 'completed',
        text: outcome.text,
        reasoning: outcome.reasoning,
        usage: outcome.usage,
      };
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

function toUserRecord(
  message: UserMessageInput,
  turnId: string,
): TranscriptMessage {
  return {
    kind: 'message',
    id: randomUUID(),
    turnId,
    at: new Date().toISOString(),
    role: 'user',
    parts: [{ type: 'text', text: message }],
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
