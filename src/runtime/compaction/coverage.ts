import type { TranscriptMessage, TranscriptRecord } from '../../types/index.js';

/**
 * Choose the coverage cut for compaction (D8): summarize everything older than
 * the verbatim tail. The cut never splits a tool-call / tool-result pair —
 * if the would-be first tail message is a tool result, walk back so its
 * matching assistant tool-call stays in the tail too.
 *
 * `messages` is already marker-free — callers filter the transcript once.
 *
 * @returns index in `messages` of the last covered message, or `-1` when there
 * is nothing to compact (tail would include everything).
 */
export function coverageCutIndex(
  messages: TranscriptMessage[],
  verbatimTail: number,
): number {
  if (messages.length === 0) return -1;

  const tail = Math.max(0, verbatimTail);
  if (tail >= messages.length) return -1;

  let firstTail = messages.length - tail;
  firstTail = alignToolPair(messages, firstTail);
  // Everything before firstTail is covered.
  return firstTail - 1;
}

/** Move `firstTail` earlier so a tool-result is never first in the tail alone. */
function alignToolPair(
  messages: TranscriptMessage[],
  firstTail: number,
): number {
  let i = firstTail;
  while (i < messages.length && i > 0) {
    const msg = messages[i];
    if (msg?.role !== 'tool') break;
    // Include the preceding assistant (tool-call) in the tail.
    i -= 1;
  }
  return i;
}

export function coveredSlice(
  records: TranscriptRecord[],
  coversThroughId: string,
): TranscriptMessage[] {
  const out: TranscriptMessage[] = [];
  for (const record of records) {
    if (record.kind !== 'message') continue;
    out.push(record);
    if (record.id === coversThroughId) break;
  }
  return out;
}
