import type { CompactionConfig } from './compaction.js';

/**
 * Model call knobs forwarded to AI SDK. `providerOptions` is an opaque bag
 * ari does not interpret — the sanctioned path for provider-specific features
 * while ari stays provider-agnostic.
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
  compaction?: CompactionConfig;
  modelParams?: ModelParams;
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

export interface CreateSessionOptions {
  /** Caller-supplied session id; ari mints a UUID when omitted. */
  sessionId?: string;
  userId?: string;
  config?: SessionConfig;
  metadata?: Record<string, unknown>;
}
