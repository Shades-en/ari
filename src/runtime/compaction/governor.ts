import { randomUUID } from 'node:crypto';

import { CompactionError, describeError, SessionStoreError } from '../../errors.js';
import { pendingUsage } from '../token-usage.js';

import { coveredSlice, coverageCutIndex } from './coverage.js';

import type { SummarizeCompaction } from './strategy.js';
import type {
  CompactionMarker,
  TokenUsage,
  TranscriptMessage,
  TranscriptRecord,
} from '../../types/index.js';
import type { EventChannel } from '../event-channel.js';
import type { TranscriptWriter } from '../transcript-writer.js';
import type { LanguageModel } from 'ai';

export interface CompactionPolicy {
  threshold: number;
  verbatimTail: number;
  model: LanguageModel;
}

export interface CompactOutcome {
  /** Present when a marker was appended. */
  marker?: CompactionMarker;
  /** Lowered watermark after a successful marker append. */
  watermark?: TokenUsage;
}

/**
 * When/validation/marker-stamping for compaction (D7, D16.4). Soft-fails
 * summarization on the automatic path; manual force can hard-fail.
 */
export class CompactionGovernor {
  constructor(private readonly strategy: SummarizeCompaction) {}

  overThreshold(watermark: TokenUsage | undefined, threshold: number): boolean {
    if (watermark === undefined) return false;
    return watermark.inputTokens >= threshold;
  }

  /**
   * Automatic path: no-op under threshold; soft-fail on summarization errors.
   * @returns post-compaction watermark when a marker was appended.
   */
  async maybeCompact(args: {
    turnId: string;
    channel: EventChannel;
    writer: TranscriptWriter;
    context: TranscriptRecord[];
    watermark: TokenUsage | undefined;
    policy: CompactionPolicy;
    abortSignal: AbortSignal;
  }): Promise<TokenUsage | undefined> {
    if (!this.overThreshold(args.watermark, args.policy.threshold)) {
      return undefined;
    }
    const outcome = await this.runCompact({ ...args, softFail: true });
    return outcome.watermark;
  }

  /**
   * Force compact (manual / overflow already gated by caller). Ignores threshold.
   * @param softFail — `true` emits soft `error` and returns empty; `false` throws.
   */
  async forceCompact(args: {
    turnId: string;
    channel?: EventChannel;
    writer: TranscriptWriter;
    context: TranscriptRecord[];
    watermark: TokenUsage | undefined;
    policy: CompactionPolicy;
    abortSignal: AbortSignal;
    softFail: boolean;
  }): Promise<CompactOutcome> {
    return this.runCompact(args);
  }

  private async runCompact(args: {
    turnId: string;
    channel?: EventChannel;
    writer: TranscriptWriter;
    context: TranscriptRecord[];
    watermark: TokenUsage | undefined;
    policy: CompactionPolicy;
    abortSignal: AbortSignal;
    softFail: boolean;
  }): Promise<CompactOutcome> {
    const messages = args.context.filter(
      (r): r is TranscriptMessage => r.kind === 'message',
    );
    const cut = coverageCutIndex(messages, args.policy.verbatimTail);
    if (cut < 0) return {};

    const coversThrough = messages[cut];
    if (coversThrough === undefined) return {};

    const prior = lastMarker(args.context);
    // Same coverage as the latest marker — nothing new to fold (stale watermark
    // after a partial persist, or a second compact with no new messages).
    if (prior?.coversThrough === coversThrough.id) return {};

    const tokensBefore = args.watermark?.inputTokens ?? 0;
    args.channel?.emit({
      type: 'compaction-started',
      turnId: args.turnId,
      tokensBefore,
    });

    try {
      const covered = coveredSlice(args.context, coversThrough.id);
      const from = sliceAfterPriorMarker(covered, prior?.coversThrough);
      const summary = await this.strategy.summarize(
        args.policy.model,
        from,
        args.abortSignal,
        prior?.summary,
      );
      const tokensAfter = estimateTokensAfter(summary, messages, cut);
      const marker: CompactionMarker = {
        kind: 'compaction',
        id: randomUUID(),
        turnId: args.turnId,
        at: new Date().toISOString(),
        summary,
        coversThrough: coversThrough.id,
        tokensBefore,
        tokensAfter,
      };
      // Marker.tokensAfter is the UI estimate; watermark waits for streamStep.
      const watermark = pendingUsage();
      await args.writer.appendStep([marker], watermark);
      args.context.push(marker);
      args.channel?.emit({
        type: 'compaction-finished',
        turnId: args.turnId,
        tokensBefore,
        tokensAfter,
      });
      return { marker, watermark };
    } catch (error) {
      if (error instanceof SessionStoreError) throw error;
      const message = describeError(error);
      const compactionError = new CompactionError(message, { cause: error });
      if (!args.softFail) throw compactionError;
      // Soft path: error event with compaction-failure; turn continues (D16.4).
      // Does not reject the turn, so log explicitly — nothing else will.
      console.error(
        `[ari] compaction failed (soft): ${compactionError.message}`,
      );
      args.channel?.emit({
        type: 'error',
        turnId: args.turnId,
        code: 'compaction-failure',
        message: compactionError.message,
      });
      return {};
    }
  }
}

function lastMarker(
  context: TranscriptRecord[],
): CompactionMarker | undefined {
  let last: CompactionMarker | undefined;
  for (const record of context) {
    if (record.kind === 'compaction') last = record;
  }
  return last;
}

/** Messages after the prior marker's coverage — rolling input is prior.summary + this slice. */
function sliceAfterPriorMarker(
  covered: TranscriptMessage[],
  priorThrough: string | undefined,
): TranscriptMessage[] {
  if (priorThrough === undefined) return covered;
  const idx = covered.findIndex((m) => m.id === priorThrough);
  if (idx === -1) return covered;
  return covered.slice(idx + 1);
}

/** Rough tokensAfter without a tokenizer (D17 — model-reported only elsewhere). */
function estimateTokensAfter(
  summary: string,
  messages: TranscriptMessage[],
  cutIndex: number,
): number {
  const tail = messages.slice(cutIndex + 1);
  let chars = summary.length;
  for (const msg of tail) {
    chars += JSON.stringify(msg.parts).length;
  }
  return Math.max(1, Math.ceil(chars / 4));
}
