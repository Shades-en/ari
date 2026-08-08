import type { AriErrorCode } from './errors.js';

/**
 * Shared public types — only types used by more than one module live here.
 * Single-consumer types stay next to their owner (e.g. Agent in agent.ts,
 * Session in session.ts).
 *
 * The surface grows per ticket — nothing here is speculative
 * (design: class-diagram.md D20/D25/D27).
 */

/** Side-effect class for wave scheduling (D9). */
export type ToolEffect = 'read' | 'write' | 'destructive';

/** Token usage in ari's own vocabulary, mapped from model-reported usage (D17). */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

/** User turn input. Widens later when richer input (parts, attachments) lands. */
export type UserMessageInput = string;

export interface TextPart {
  type: 'text';
  text: string;
}
export interface ReasoningPart {
  type: 'reasoning';
  text: string;
}
export interface ToolCallPart {
  type: 'tool-call';
  toolCallId: string;
  toolName: string;
  input: unknown;
}
export interface ToolResultPart {
  type: 'tool-result';
  toolCallId: string;
  toolName: string;
  output: unknown;
  isError: boolean;
}

/** All part kinds; prefer role-specific part unions on message variants. */
export type MessagePart =
  | TextPart
  | ReasoningPart
  | ToolCallPart
  | ToolResultPart;

/** Parts an assistant transcript row may carry. */
export type AssistantMessagePart = TextPart | ReasoningPart | ToolCallPart;

interface TranscriptMessageBase {
  kind: 'message';
  id: string;
  turnId: string;
  at: string;
}

export interface UserMessage extends TranscriptMessageBase {
  role: 'user';
  parts: TextPart[];
}

export interface AssistantMessage extends TranscriptMessageBase {
  role: 'assistant';
  parts: AssistantMessagePart[];
  /** Set when the turn was halted mid-stream / mid-tools (D3). */
  interrupted?: true;
}

export interface ToolMessage extends TranscriptMessageBase {
  role: 'tool';
  parts: ToolResultPart[];
}

/**
 * Role-discriminated transcript message. The record union grows later with
 * compaction markers (`kind`), orthogonal to this `role` split.
 */
export type TranscriptMessage = UserMessage | AssistantMessage | ToolMessage;

export type TranscriptRecord = TranscriptMessage;

/** Typed semantic events — ari vocabulary, never raw provider chunks (D10). */
export type AriEvent =
  | { type: 'turn-started'; sessionId: string; turnId: string }
  | { type: 'reasoning-delta'; turnId: string; delta: string }
  | { type: 'text-delta'; turnId: string; delta: string }
  | {
      type: 'tool-wave-started';
      turnId: string;
      calls: {
        toolCallId: string;
        toolName: string;
        effect: ToolEffect;
      }[];
    }
  | {
      type: 'tool-result';
      turnId: string;
      toolCallId: string;
      toolName: string;
      output: unknown;
      isError: boolean;
    }
  | { type: 'message-steered'; turnId: string; messageId: string }
  | { type: 'step-finished'; turnId: string; stepIndex: number; usage: TokenUsage }
  | {
      type: 'turn-finished';
      turnId: string;
      outcome: 'completed';
      usage: TokenUsage;
      stopReason?: 'max-steps';
    }
  | { type: 'turn-halted'; turnId: string; usage: TokenUsage }
  | { type: 'error'; turnId: string; code: AriErrorCode; message: string };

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

/**
 * Model call knobs forwarded to AI SDK. `providerOptions` is an opaque bag
 * ari does not interpret — the sanctioned path for provider-specific features
 * (OpenAI reasoning, Anthropic thinking budget, …) while ari stays neutral.
 */
export interface ModelParams {
  temperature?: number;
  maxOutputTokens?: number;
  topP?: number;
  topK?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  stopSequences?: string[];
  seed?: number;
  headers?: Record<string, string | undefined>;
  providerOptions?: Record<string, Record<string, unknown>>;
}

/**
 * Context for an agent-default instructions callback (code on the agent — never
 * stored in session meta). Session/turn overrides remain plain strings (D14).
 */
export interface InstructionsContext {
  sessionId: string;
  userId: string;
  metadata: Record<string, unknown>;
  /** Session config selections (data), before the agent instruction default. */
  config: SessionConfig;
}

/** Agent-default instructions: static string or derived from session ctx. */
export type Instructions =
  | string
  | ((ctx: InstructionsContext) => string);

/**
 * Session config is pure data — serializable selections into the agent's
 * registries, never code (D14/D26). Effective config at turn start =
 * agent defaults ◃ session meta ◃ turn override; last write wins.
 */
export interface SessionConfig {
  model?: string;
  /** Plain string only — callbacks belong on `createAgent`, not in meta. */
  instructions?: string;
  /** Narrowing only — names must exist in the agent's tool registry (D14). */
  tools?: string[];
  maxSteps?: number;
  modelParams?: ModelParams;
}

export interface CreateSessionOptions {
  /** Caller-supplied session id; ari mints a UUID when omitted. */
  sessionId?: string;
  userId?: string;
  config?: SessionConfig;
  metadata?: Record<string, unknown>;
}
