/**
 * Typed error hierarchy (design: agent-loop.md D16).
 *
 * The skeleton ships the base class plus the session/config subclasses.
 * Provider-failure classification (`ProviderError` with retry policy) arrives
 * in a later ticket; until then provider failures surface as a plain
 * `AriError` with code `provider-failure`.
 */
export type AriErrorCode =
  | 'agent-closed'
  | 'config-invalid'
  | 'events-already-consumed'
  | 'no-active-turn'
  | 'provider-failure'
  | 'session-already-exists'
  | 'session-busy'
  | 'session-not-found';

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

/** Stable string for unknown thrown values (provider / tool / wrap paths). */
export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
