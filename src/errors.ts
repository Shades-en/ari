/**
 * Typed error hierarchy (design: agent-loop.md D16).
 *
 * Provider failures: AI SDK retries, then {@link ProviderError}.
 * Store write failures: fail fast as {@link SessionStoreError} (D16.3).
 */
export type AriErrorCode =
  | 'agent-closed'
  | 'compaction-failure'
  | 'config-invalid'
  | 'events-already-consumed'
  | 'no-active-turn'
  | 'provider-failure'
  | 'session-already-exists'
  | 'session-busy'
  | 'session-not-found'
  | 'session-store';

export class AriError extends Error {
  readonly code: AriErrorCode;

  constructor(code: AriErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AriError';
    this.code = code;
  }
}

export class ConfigError extends AriError {
  constructor(message: string, options?: ErrorOptions) {
    super('config-invalid', message, options);
    this.name = 'ConfigError';
  }
}

export class SessionNotFoundError extends AriError {
  readonly sessionId: string;

  constructor(sessionId: string) {
    super('session-not-found', `Session not found: ${sessionId}`);
    this.name = 'SessionNotFoundError';
    this.sessionId = sessionId;
  }
}

export class SessionAlreadyExistsError extends AriError {
  readonly sessionId: string;

  constructor(sessionId: string) {
    super('session-already-exists', `Session already exists: ${sessionId}`);
    this.name = 'SessionAlreadyExistsError';
    this.sessionId = sessionId;
  }
}

/** One running turn per session (ADR-0002) — a second `run` while busy. */
export class SessionBusyError extends AriError {
  readonly sessionId: string;

  constructor(sessionId: string) {
    super(
      'session-busy',
      `Session already has a running turn: ${sessionId}`,
    );
    this.name = 'SessionBusyError';
    this.sessionId = sessionId;
  }
}

/** `steer` / `queue` while the session has no running turn (D20). */
export class NoActiveTurnError extends AriError {
  readonly sessionId: string;

  constructor(sessionId: string) {
    super(
      'no-active-turn',
      `Session has no active turn to receive mid-turn input: ${sessionId}`,
    );
    this.name = 'NoActiveTurnError';
    this.sessionId = sessionId;
  }
}

/** `run` / `complete` after {@link Agent.close}. */
export class AgentClosedError extends AriError {
  constructor() {
    super('agent-closed', 'Agent is closed and no longer accepts turns');
    this.name = 'AgentClosedError';
  }
}

/**
 * Provider call failed after AI SDK retries (D16.2). Session is idle with
 * pre-failure steps persisted — the caller may `run` again on the same session.
 */
export class ProviderError extends AriError {
  constructor(message: string, options?: ErrorOptions) {
    super('provider-failure', message, options);
    this.name = 'ProviderError';
  }
}

/** Session store write/read failed — fail fast, never run from memory (D16.3). */
export class SessionStoreError extends AriError {
  constructor(message: string, options?: ErrorOptions) {
    super('session-store', message, options);
    this.name = 'SessionStoreError';
  }
}

/**
 * Compaction summarization failed (D16.4). Soft at the loop — emitted as an
 * `error` event with this code; the turn continues and retries next checkpoint.
 */
export class CompactionError extends AriError {
  constructor(message: string, options?: ErrorOptions) {
    super('compaction-failure', message, options);
    this.name = 'CompactionError';
  }
}

/** Stable string for unknown thrown values (provider / tool / wrap paths). */
export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Wrap an unknown failure as {@link ProviderError}, preserving cause. */
export function toProviderError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  return new ProviderError(describeError(error), { cause: error });
}

/** Wrap an unknown store failure as {@link SessionStoreError}. */
export function toSessionStoreError(error: unknown): SessionStoreError {
  if (error instanceof SessionStoreError) return error;
  return new SessionStoreError(describeError(error), { cause: error });
}
