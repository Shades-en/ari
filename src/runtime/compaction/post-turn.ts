import type { CompactionGovernor } from './governor.js';
import type { TokenUsage, TranscriptRecord } from '../../types/index.js';
import type { ResolvedTurnConfig } from '../config-resolver.js';
import type { EventChannel } from '../event-channel.js';
import type { TranscriptWriter } from '../transcript-writer.js';

/** Overflow at turn start — only when already over threshold (D7/D6).
 * Returns the lowered watermark after a marker, else `undefined` (keep current).
 */
export async function maybeOverflowCompact(args: {
  compaction: CompactionGovernor;
  turnId: string;
  channel: EventChannel;
  writer: TranscriptWriter;
  context: TranscriptRecord[];
  watermark: TokenUsage | undefined;
  resolved: ResolvedTurnConfig;
  abortSignal: AbortSignal;
}): Promise<TokenUsage | undefined> {
  const policy = args.resolved.compaction;
  if (policy === undefined) return undefined;
  if (!args.compaction.overThreshold(args.watermark, policy.threshold)) {
    return undefined;
  }
  // Compact already persisted; watermark patch did not. The new user message
  // would advance the cut and stamp a second marker. First streamStep reports
  // the derived-context size (D17).
  if (args.context.at(-2)?.kind === 'compaction') {
    return undefined;
  }
  return args.compaction.maybeCompact({
    turnId: args.turnId,
    channel: args.channel,
    writer: args.writer,
    context: args.context,
    watermark: args.watermark,
    policy,
    abortSignal: args.abortSignal,
  });
}

/** After turn-finished — next turn starts pre-compacted (D7). */
export async function postTurnCompact(args: {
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
