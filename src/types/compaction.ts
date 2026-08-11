import type { CompactionMarker } from './transcript.js';

/**
 * Compaction knobs (D7/D8). `threshold` is absolute model-reported input
 * tokens — set it to ~80% of the model's context window (defaults table).
 * Omit the whole `compaction` object on the agent to disable *automatic*
 * compaction; `session.compact()` still works on demand.
 */
export interface CompactionConfig {
  /** Trigger when watermark.inputTokens ≥ this (default 102400). */
  threshold?: number;
  /** Last N messages kept verbatim; cut never splits a tool pair (default 10). */
  verbatimTail?: number;
  /** Cheap summarizer model name; falls back to the session model. */
  model?: string;
}

/** Options for on-demand `session.compact()`. */
export interface CompactOptions {
  /** Override verbatim tail for this call only. */
  verbatimTail?: number;
}

/** Result of on-demand `session.compact()`. */
export interface CompactResult {
  compacted: boolean;
  marker?: CompactionMarker;
}
