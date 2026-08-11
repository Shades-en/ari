import { toUserRecord } from './transcript-records.js';

import type { CompactionGovernor } from './compaction-governor.js';
import type { ResolvedTurnConfig } from './config-resolver.js';
import type { EventChannel } from './event-channel.js';
import type { Inbox } from './inbox.js';
import type { TranscriptWriter } from './transcript-writer.js';
import type { TokenUsage, TranscriptRecord } from '../types/index.js';

/**
 * Checkpoint absorb (D2/D4): pull steered messages from the Inbox into the
 * running turn's context + transcript, emitting `message-steered` each.
 * Then hand off to CompactionGovernor when over threshold (D7).
 */
export async function absorbSteered(args: {
  inbox: Inbox;
  turnId: string;
  channel: EventChannel;
  writer: TranscriptWriter;
  context: TranscriptRecord[];
}): Promise<void> {
  const steers = args.inbox.takeSteers();
  if (steers.length === 0) return;

  const records = steers.map((entry) => {
    const record = toUserRecord(entry.message, args.turnId);
    record.id = entry.messageId;
    return record;
  });

  args.context.push(...records);
  await args.writer.appendRecords(records);

  for (const record of records) {
    args.channel.emit({
      type: 'message-steered',
      turnId: args.turnId,
      messageId: record.id,
    });
  }
}

/** Checkpoint compaction: after steers, compact when watermark ≥ threshold. */
export async function checkpointCompact(args: {
  compaction: CompactionGovernor;
  turnId: string;
  channel: EventChannel;
  writer: TranscriptWriter;
  context: TranscriptRecord[];
  watermark: TokenUsage | undefined;
  resolved: ResolvedTurnConfig;
  abortSignal: AbortSignal;
}): Promise<TokenUsage | undefined> {
  if (args.resolved.compaction === undefined) return undefined;
  return args.compaction.maybeCompact({
    turnId: args.turnId,
    channel: args.channel,
    writer: args.writer,
    context: args.context,
    watermark: args.watermark,
    policy: args.resolved.compaction,
    abortSignal: args.abortSignal,
  });
}
