/**
 * ari — an agentic runtime orchestrator, consumed as a TypeScript library.
 *
 * Public surface (class-diagram.md): the factory, the Agent/Session/TurnHandle
 * interfaces, the SessionStore port with its adapters, events, and typed
 * errors. Everything else is implementation.
 */
export { createAgent } from './agent.js';
export type { Agent, AgentConfig } from './agent.js';
export { memorySessionStore } from './store/memory.js';
export {
  AriError,
  ConfigError,
  SessionAlreadyExistsError,
  SessionNotFoundError,
} from './errors.js';

export type { AriErrorCode } from './errors.js';
export type { Session } from './session/session.js';
export type {
  AriEvent,
  CreateSessionOptions,
  MessagePart,
  SessionConfig,
  TokenUsage,
  TranscriptMessage,
  TranscriptRecord,
  TurnHandle,
  TurnResult,
  UserMessageInput,
} from './types.js';
export type {
  SessionMeta,
  SessionMetaPatch,
  SessionStore,
} from './store/types.js';
