import { toModelMessages } from './to-model-messages.js';

import type {
  CompactionMarker,
  TranscriptMessage,
  TranscriptRecord,
} from '../types/index.js';
import type { ModelMessage } from 'ai';

/**
 * Transcript → Context projection (ADR-0003 / D8): byte-stable system is applied
 * separately; here we build conversation messages as
 * `[latest marker summary as user][messages after coversThrough]`, or the full
 * message list when no marker exists.
 */
export function deriveModelMessages(records: TranscriptRecord[]): ModelMessage[] {
  const messages = messageRecords(records);
  const marker = latestMarker(records);
  if (marker === undefined) return toModelMessages(messages);

  const idx = messages.findIndex((m) => m.id === marker.coversThrough);
  const after = idx === -1 ? messages : messages.slice(idx + 1);
  return [
    { role: 'user', content: marker.summary },
    ...toModelMessages(after),
  ];
}

/** Latest compaction marker in transcript order, if any. */
export function latestMarker(
  records: TranscriptRecord[],
): CompactionMarker | undefined {
  for (let i = records.length - 1; i >= 0; i--) {
    const record = records[i];
    if (record?.kind === 'compaction') return record;
  }
  return undefined;
}

function messageRecords(records: TranscriptRecord[]): TranscriptMessage[] {
  return records.filter((r): r is TranscriptMessage => r.kind === 'message');
}
