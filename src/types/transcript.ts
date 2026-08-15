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
 * Role-discriminated transcript message. Compaction markers use `kind`
 * (orthogonal to this `role` split) — see {@link CompactionMarker}.
 */
export type TranscriptMessage = UserMessage | AssistantMessage | ToolMessage;

/**
 * Append-only compaction marker (D8 / ADR-0003). Context derivation reads the
 * latest one; the transcript keeps every prior message plus markers in place.
 */
export interface CompactionMarker {
  kind: 'compaction';
  id: string;
  turnId: string;
  at: string;
  summary: string;
  /** Last message id covered by the summary (verbatim tail starts after). */
  coversThrough: string;
  tokensBefore: number;
  tokensAfter: number;
}

export type TranscriptRecord = TranscriptMessage | CompactionMarker;
