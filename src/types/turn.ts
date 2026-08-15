import type { AriEvent } from './events.js';
import type { TokenUsage } from './usage.js';

/** User turn input. Widens later when richer input (parts, attachments) lands. */
export type UserMessageInput = string;

export interface TurnResult {
  sessionId: string;
  turnId: string;
  outcome: 'completed' | 'halted';
  text: string;
  /** Accumulated reasoning for the turn; empty when the model produced none. */
  reasoning: string;
  usage: TokenUsage;
  /** Present when the step cap ended the turn (D16.5) — not an error. */
  stopReason?: 'max-steps';
}

/**
 * The turn handle (D10/D27): `events` streams typed events (buffered,
 * non-lossy, single iteration — a late iterator replays from the start);
 * `result` resolves independently of whether `events` is consumed.
 * `halt()` is sugar for `session.halt()` (D19).
 */
export interface TurnHandle {
  readonly turnId: string;
  readonly events: AsyncIterable<AriEvent>;
  readonly result: Promise<TurnResult>;
  halt(): Promise<{ halted: boolean }>;
}
