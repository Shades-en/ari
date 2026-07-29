import type { AriErrorCode } from './errors.js';

/**
 * Shared public types — only types used by more than one module live here.
 * Single-consumer types stay next to their owner (e.g. Agent in agent.ts,
 * Session in session.ts).
 *
 * The surface grows per ticket — nothing here is speculative
 * (design: class-diagram.md D20/D25/D27).
 */

/** Token usage in ari's own vocabulary, mapped from model-reported usage (D17). */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

/** User turn input. Widens later when richer input (parts, attachments) lands. */
export type UserMessageInput = string;

export type MessagePart =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | {
      type: 'tool-call';
      toolCallId: string;
      toolName: string;
      input: unknown;
    }
  | {
      type: 'tool-result';
      toolCallId: string;
      toolName: string;
      output: unknown;
      isError: boolean;
    };

/**
 * A transcript record. The Transcript is append-only and never rewritten
 * (ADR-0004); the record union grows in later tickets (compaction markers).
 */
export interface TranscriptMessage {
  kind: 'message';
  id: string;
  turnId: string;
  at: string;
  role: 'user' | 'assistant' | 'tool';
  parts: MessagePart[];
}

export type TranscriptRecord = TranscriptMessage;

/** Typed semantic events — ari vocabulary, never raw provider chunks (D10). */
export type AriEvent =
  | { type: 'turn-started'; sessionId: string; turnId: string }
  | { type: 'reasoning-delta'; turnId: string; delta: string }
  | { type: 'text-delta'; turnId: string; delta: string }
  | {
      type: 'tool-result';
      turnId: string;
      toolCallId: string;
      toolName: string;
      output: unknown;
      isError: boolean;
    }
  | { type: 'step-finished'; turnId: string; stepIndex: number; usage: TokenUsage }
  | {
      type: 'turn-finished';
      turnId: string;
      outcome: 'completed';
      usage: TokenUsage;
      stopReason?: 'max-steps';
    }
  | { type: 'error'; turnId: string; code: AriErrorCode; message: string };

export interface TurnResult {
  sessionId: string;
  turnId: string;
  outcome: 'completed';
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
 */
export interface TurnHandle {
  readonly turnId: string;
  readonly events: AsyncIterable<AriEvent>;
  readonly result: Promise<TurnResult>;
}

/**
 * Session config is pure data — serializable selections into the agent's
 * registries, never code (D14/D26). At turn start: session meta over agent
 * defaults (`Runtime` merge). Turn-level override + write-back come later.
 */
export interface SessionConfig {
  model?: string;
  instructions?: string;
  maxSteps?: number;
}

export interface CreateSessionOptions {
  /** Caller-supplied session id; ari mints a UUID when omitted. */
  sessionId?: string;
  userId?: string;
  config?: SessionConfig;
  metadata?: Record<string, unknown>;
}
