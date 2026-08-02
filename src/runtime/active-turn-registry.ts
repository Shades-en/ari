import { SessionBusyError } from '../errors.js';

interface ActiveTurn {
  abort: AbortController;
  /** Settles when the turn reaches Idle (completed / halted / failed). */
  done: Promise<void>;
}

/**
 * sessionId → running turn (ADR-0002 / D3). Enforces one turn per session and
 * owns the halt AbortController the loop passes to the model and tools.
 */
export class ActiveTurnRegistry {
  private readonly active = new Map<string, ActiveTurn>();

  /** Register a new turn; throws {@link SessionBusyError} if one is running. */
  claim(sessionId: string, done: Promise<void>): AbortController {
    if (this.active.has(sessionId)) {
      throw new SessionBusyError(sessionId);
    }
    const abort = new AbortController();
    this.active.set(sessionId, { abort, done });
    // Avoid unhandled rejection if nobody awaits `done` (close drains it).
    done.catch(() => undefined);
    return abort;
  }

  release(sessionId: string): void {
    this.active.delete(sessionId);
  }

  /** Idempotent: idle → `{ halted: false }`; running → abort + `{ halted: true }`. */
  halt(sessionId: string): { halted: boolean } {
    const turn = this.active.get(sessionId);
    if (turn === undefined) return { halted: false };
    if (!turn.abort.signal.aborted) turn.abort.abort();
    return { halted: true };
  }

  /** Abort every running turn (used by `agent.close`). */
  haltAll(): void {
    for (const turn of this.active.values()) {
      if (!turn.abort.signal.aborted) turn.abort.abort();
    }
  }

  /** Wait until every registered turn has settled. */
  async drain(): Promise<void> {
    const pending = [...this.active.values()].map((turn) => turn.done);
    await Promise.allSettled(pending);
  }
}
