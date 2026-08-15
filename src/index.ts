/**
 * ari — an agentic runtime orchestrator, consumed as a TypeScript library.
 *
 * Public surface (class-diagram.md): the factory, Agent/Session types,
 * SessionStore port with its adapters, events, and typed errors.
 * Everything else is implementation. Construct via createAgent — not `new Agent`.
 */
export { createAgent } from './agent.js';
export type { Agent, AgentConfig, AgentRunOptions } from './agent.js';
export { memorySessionStore } from './store/memory.js';
export { defineTool } from './tools/define-tool.js';
export type {
  DefineToolOptions,
  Tool,
  ToolContext,
} from './tools/define-tool.js';
export {
  AgentClosedError,
  AriError,
  CompactionError,
  ConfigError,
  NoActiveTurnError,
  ProviderError,
  SessionAlreadyExistsError,
  SessionBusyError,
  SessionNotFoundError,
  SessionStoreError,
} from './errors.js';

export type { AriErrorCode } from './errors.js';
export type { Session } from './session/session.js';
export type {
  AriEvent,
  AssistantMessage,
  AssistantMessagePart,
  CompactOptions,
  CompactResult,
  CompactionConfig,
  CompactionMarker,
  CreateSessionOptions,
  Instructions,
  InstructionsContext,
  MessagePart,
  ModelParams,
  SessionConfig,
  TokenUsage,
  ToolCallPart,
  ToolEffect,
  ToolMessage,
  ToolResultPart,
  TranscriptMessage,
  TranscriptRecord,
  TurnHandle,
  TurnResult,
  UserMessage,
  UserMessageInput,
} from './types/index.js';
export type {
  SessionMeta,
  SessionMetaPatch,
  SessionStore,
} from './store/types.js';
