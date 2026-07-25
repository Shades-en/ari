import { ConfigError, SessionAlreadyExistsError } from './errors.js';
import { ProviderGateway } from './provider/gateway.js';
import { Runtime } from './runtime/runtime.js';
import { SessionLifecycle } from './session/lifecycle.js';
import { Session } from './session/session.js';
import { memorySessionStore } from './store/memory.js';

import type { SessionStore } from './store/types.js';
import type {
  CreateSessionOptions,
  SessionConfig,
  TurnHandle,
  TurnResult,
  UserMessageInput,
} from './types.js';
import type { LanguageModel } from 'ai';

/**
 * Agent construction config. Models are registered BY NAME — sessions store
 * names (data), code holds instances (D14/D20). `LanguageModel` is the one
 * external type on the surface (ADR-0001). Serializable defaults
 * (`instructions`, later model name / params) merge under session config at
 * turn start (D14).
 */
export interface AgentConfig {
  models: Record<string, LanguageModel>;
  defaultModel: string;
  store?: SessionStore;
  instructions?: string;
}

/**
 * Options for `agent.run` / `agent.complete` (D25). Same shape as
 * {@link CreateSessionOptions} — one field name, `sessionId`.
 *
 * - omitted → create (ari mints). Optional `userId` / `config` / `metadata`
 *   apply. For a **caller-chosen** id use `getOrCreate(sessionId)` /
 *   `createSession({ sessionId })` first (create-vs-resume stay distinct; D12).
 * - set → resume that session (must exist). Create fields are ignored.
 */
export type AgentRunOptions = CreateSessionOptions;

/**
 * Session factory + binder (D25). Thin ctor: store / lifecycle / runtime —
 * wiring and validation live in {@link createAgent}. Extension is registries
 * and ports, not subclassing.
 */
export class Agent {
  constructor(
    private readonly store: SessionStore,
    private readonly lifecycle: SessionLifecycle,
    private readonly runtime: Runtime,
  ) {}

  /** Create — throws SessionAlreadyExistsError if a supplied sessionId exists (D12). */
  async createSession(options?: CreateSessionOptions): Promise<Session> {
    const id = await this.lifecycle.create(options);
    return this.bind(id);
  }

  /** Pure binding, no I/O — existence is checked on the first operation (D12). */
  session(id: string): Session {
    return this.bind(id);
  }

  /**
   * Explicit create-if-missing for a caller-supplied id (D12 amendment).
   * Unlike `session(id)`, the returned session always exists in the store.
   */
  async getOrCreate(
    sessionId: string,
    options: Omit<CreateSessionOptions, 'sessionId'> = {},
  ): Promise<Session> {
    if ((await this.store.getMeta(sessionId)) !== null) {
      return this.bind(sessionId);
    }
    try {
      await this.lifecycle.create({ ...options, sessionId });
    } catch (error) {
      // Concurrent getOrCreate — the other caller won the create.
      if (!(error instanceof SessionAlreadyExistsError)) throw error;
    }
    return this.bind(sessionId);
  }

  /**
   * Create-or-bind sugar: no sessionId → create + run; with sessionId → resume + run
   * (missing id fails — not getOrCreate). Returns `{ session, handle }`.
   */
  async run(
    message: UserMessageInput,
    options: AgentRunOptions = {},
  ): Promise<{ session: Session; handle: TurnHandle }> {
    const session = await this.resolveSession(options);
    const handle = await session.run(message);
    return { session, handle };
  }

  /**
   * Non-streaming sugar: `run` then await `handle.result`.
   * Returns `{ session, result }`.
   */
  async complete(
    message: UserMessageInput,
    options: AgentRunOptions = {},
  ): Promise<{ session: Session; result: TurnResult }> {
    const session = await this.resolveSession(options);
    const result = await session.complete(message);
    return { session, result };
  }

  private bind(id: string): Session {
    return new Session(id, this.lifecycle, this.runtime);
  }

  private async resolveSession(options: AgentRunOptions): Promise<Session> {
    if (options.sessionId !== undefined) return this.bind(options.sessionId);
    return this.bind(await this.lifecycle.create(options));
  }
}

/**
 * Public factory (D20/D25): validates registration once, wires the
 * collaborator graph, and returns an {@link Agent}.
 */
export function createAgent(config: AgentConfig): Agent {
  validate(config);

  const store = config.store ?? memorySessionStore();
  const lifecycle = new SessionLifecycle(store);
  const defaultModel = config.models[config.defaultModel];
  if (defaultModel === undefined) {
    throw new ConfigError(`defaultModel not registered: ${config.defaultModel}`);
  }
  const gateway = new ProviderGateway(defaultModel);
  const defaults: SessionConfig = {
    ...(config.instructions !== undefined
      ? { instructions: config.instructions }
      : {}),
  };
  const runtime = new Runtime(store, gateway, defaults);

  return new Agent(store, lifecycle, runtime);
}

function validate(config: AgentConfig): void {
  if (Object.keys(config.models).length === 0) {
    throw new ConfigError('at least one model must be registered');
  }
  if (!(config.defaultModel in config.models)) {
    throw new ConfigError(
      `defaultModel not registered: ${config.defaultModel}`,
    );
  }
}
