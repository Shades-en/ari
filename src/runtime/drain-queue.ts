import { randomUUID } from 'node:crypto';

import {
  AriError,
  SessionNotFoundError,
  toSessionStoreError,
} from '../errors.js';

import { toUserRecord } from './transcript-records.js';
import { runTurnLoop } from './turn-loop.js';

import type { CompactionGovernor } from './compaction/governor.js';
import type { ConfigResolver, ResolvedTurnConfig } from './config-resolver.js';
import type { EventChannel } from './event-channel.js';
import type { Inbox } from './inbox.js';
import type { StepExecutor } from './step-executor.js';
import type { TranscriptWriter } from './transcript-writer.js';
import type { SessionStore } from '../store/types.js';
import type { TokenUsage, TranscriptRecord, TurnResult } from '../types/index.js';

/** Run turns until the Inbox queue is empty — one handle, one Idle (D22). */
export async function runUntilIdle(args: {
  sessionId: string;
  turnId: string;
  channel: EventChannel;
  writer: TranscriptWriter;
  inbox: Inbox;
  context: TranscriptRecord[];
  resolved: ResolvedTurnConfig;
  metadata: Record<string, unknown>;
  abortSignal: AbortSignal;
  steps: StepExecutor;
  compaction: CompactionGovernor;
  watermark: TokenUsage | undefined;
  resolver: ConfigResolver;
  store: SessionStore;
}): Promise<TurnResult> {
  let turnId = args.turnId;
  let resolved = args.resolved;
  let metadata = args.metadata;
  let watermark = args.watermark;
  let last: TurnResult;

  for (;;) {
    try {
      last = await runTurnLoop({
        sessionId: args.sessionId,
        turnId,
        channel: args.channel,
        writer: args.writer,
        contextRecords: args.context,
        resolved,
        metadata,
        abortSignal: args.abortSignal,
        steps: args.steps,
        inbox: args.inbox,
        compaction: args.compaction,
        watermark,
      });
    } catch (error) {
      args.channel.close();
      throw error;
    }

    if (last.outcome === 'halted' || args.abortSignal.aborted) {
      args.inbox.discard();
      args.channel.close();
      return last;
    }

    const next = args.inbox.peekNextQueued();
    if (next === undefined) {
      args.channel.close();
      return last;
    }

    turnId = randomUUID();
    try {
      const meta = await args.store.getMeta(args.sessionId);
      if (meta === null) {
        throw new SessionNotFoundError(args.sessionId);
      }
      resolved = args.resolver.resolve(meta, next.config);
      if (next.config !== undefined) {
        await args.resolver.persist(args.sessionId, resolved.selections);
      }
      metadata = meta.metadata ?? {};
      watermark = meta.watermark;
    } catch (error) {
      const ariError =
        error instanceof AriError ? error : toSessionStoreError(error);
      args.channel.emit({
        type: 'error',
        turnId,
        code: ariError.code,
        message: ariError.message,
      });
      args.channel.close();
      throw ariError;
    }

    args.inbox.takeNextQueued();
    const userRecord = toUserRecord(next.message, turnId);
    userRecord.id = next.messageId;
    args.channel.emit({
      type: 'turn-started',
      sessionId: args.sessionId,
      turnId,
    });
    args.writer.beginUserPersist(userRecord);
    args.context.push(userRecord);
    args.inbox.resetAbsorb();
  }
}
