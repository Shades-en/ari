import { NoActiveTurnError, SessionBusyError } from '../errors.js';

import { Inbox } from './inbox.js';

import type { SessionConfig, UserMessageInput } from '../types/index.js';

interface ActiveTurn {
  abort: AbortController;
  inbox: Inbox;
  /** Settles when the turn reaches Idle (completed / halted / failed). */
  done: Promise<void>;
}

/**
 * sessionId → running turn (ADR-0002 / D3). Enforces one turn per session,
 * owns the halt AbortController, and routes ID-addressed Inbox writes (D19).
 */
export class ActiveTurnRegistry {
  private readonly active = new Map<string, ActiveTurn>();
  /** Manual compact occupancy — not a turn; steer/halt stay NoActiveTurn. */
  private readonly holds = new Set<string>();

  /**
   * Register a new turn; throws {@link SessionBusyError} if one is running.
   * Returns the AbortController and Inbox for the loop to hold.
   */
  claim(
    sessionId: string,
    done: Promise<void>,
  ): { abort: AbortController; inbox: Inbox } {
    if (this.isBusy(sessionId)) {
      throw new SessionBusyError(sessionId);
    }
    const abort = new AbortController();
    const inbox = new Inbox();
    this.active.set(sessionId, { abort, inbox, done });
    return { abort, inbox };
  }

  release(sessionId: string): void {
    this.active.delete(sessionId);
  }

  /**
   * Occupy the session without a turn (on-demand compact). Throws
   * {@link SessionBusyError} if a turn or another hold is already active.
   */
  hold(sessionId: string): void {
    if (this.isBusy(sessionId)) {
      throw new SessionBusyError(sessionId);
    }
    this.holds.add(sessionId);
  }

  releaseHold(sessionId: string): void {
    this.holds.delete(sessionId);
  }

  /** Occupy, run `work`, then release — used by between-turn session ops. */
  async withHold<T>(
    sessionId: string,
    work: () => Promise<T>,
  ): Promise<T> {
    this.hold(sessionId);
    try {
      return await work();
    } finally {
      this.releaseHold(sessionId);
    }
  }

  /** True while a turn is registered or a compact hold is active. */
  isBusy(sessionId: string): boolean {
    return this.active.has(sessionId) || this.holds.has(sessionId);
  }

  steer(
    sessionId: string,
    message: UserMessageInput,
  ): { messageId: string } {
    return this.require(sessionId).inbox.steer(message);
  }

  queue(
    sessionId: string,
    message: UserMessageInput,
    config?: SessionConfig,
  ): { messageId: string } {
    return this.require(sessionId).inbox.queue(message, config);
  }

  /** Idempotent: idle → `{ halted: false }`; running → discard inbox + abort. */
  halt(sessionId: string): { halted: boolean } {
    const turn = this.active.get(sessionId);
    if (turn === undefined) return { halted: false };
    turn.inbox.discard();
    if (!turn.abort.signal.aborted) turn.abort.abort();
    return { halted: true };
  }

  /** Abort every running turn (used by `agent.close`). */
  haltAll(): void {
    for (const turn of this.active.values()) {
      turn.inbox.discard();
      if (!turn.abort.signal.aborted) turn.abort.abort();
    }
  }

  /** Wait until every registered turn has settled. */
  async drain(): Promise<void> {
    const pending = [...this.active.values()].map((turn) => turn.done);
    await Promise.allSettled(pending);
  }

  private require(sessionId: string): ActiveTurn {
    const turn = this.active.get(sessionId);
    if (turn === undefined) throw new NoActiveTurnError(sessionId);
    return turn;
  }
}
