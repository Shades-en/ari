/**
 * Shared public types — only types used by more than one module live here.
 * Single-consumer types stay next to their owner (e.g. Agent in agent.ts,
 * Session in session.ts).
 *
 * The surface grows per ticket — nothing here is speculative
 * (design: class-diagram.md D20/D25/D27).
 */

export type { TokenUsage, ToolEffect } from './usage.js';
export type {
  AssistantMessage,
  AssistantMessagePart,
  CompactionMarker,
  MessagePart,
  ReasoningPart,
  TextPart,
  ToolCallPart,
  ToolMessage,
  ToolResultPart,
  TranscriptMessage,
  TranscriptRecord,
  UserMessage,
} from './transcript.js';
export type {
  CompactOptions,
  CompactResult,
  CompactionConfig,
} from './compaction.js';
export type {
  CreateSessionOptions,
  Instructions,
  InstructionsContext,
  ModelParams,
  SessionConfig,
} from './config.js';
export type { AriEvent } from './events.js';
export type { TurnHandle, TurnResult, UserMessageInput } from './turn.js';
