import type { SessionLifecycle } from './lifecycle.js';
import type { Runtime } from '../runtime/runtime.js';
import type {
  CompactOptions,
  CompactResult,
  SessionConfig,
  TranscriptRecord,
  TurnHandle,
  TurnResult,
  UserMessageInput,
} from '../types/index.js';

/**
 * One session bound to an agent (D25/D28). Stateless: no I/O at construction,
 * no cached data; existence is checked on the first operation. Holds only the
 * bind address plus lifecycle + runtime — not tools/hooks/models (those stay
 * on Runtime / agent registries). Constructed via `createSession` / `session`.
 */
export class Session {
  constructor(
    readonly id: string,
    private readonly lifecycle: SessionLifecycle,
    private readonly runtime: Runtime,
  ) {}

  /**
   * Starts a Turn. Optional config patches session meta at turn start (D26).
   * Resolves at turn-started; rejects with typed errors before any event (D27).
   */
  async run(
    message: UserMessageInput,
    config?: SessionConfig,
  ): Promise<TurnHandle> {
    const { meta, records } = await this.lifecycle.load(this.id);
    return this.runtime.start(this.id, records, message, meta, config);
  }

  /**
   * Non-streaming sugar (D10): `run` then await `handle.result`. Same loop —
   * no separate execution path. Use `run` when you need events / halt.
   */
  async complete(
    message: UserMessageInput,
    config?: SessionConfig,
  ): Promise<TurnResult> {
    const handle = await this.run(message, config);
    return handle.result;
  }

  /**
   * Join the running turn at the next Checkpoint (D4). Message-only — config
   * is locked for the running turn (D26). Rejects with {@link NoActiveTurnError}
   * when idle.
   */
  steer(message: UserMessageInput): Promise<{ messageId: string }> {
    return this.runtime.steer(this.id, message);
  }

  /**
   * Hold a message until the running turn completes, then start a new turn on
   * the same handle (D4/D22). Optional config applies at that turn's boundary
   * (D26). Rejects with {@link NoActiveTurnError} when idle.
   */
  queue(
    message: UserMessageInput,
    config?: SessionConfig,
  ): Promise<{ messageId: string }> {
    return this.runtime.queue(this.id, message, config);
  }

  /**
   * Abort the running turn immediately (D3). Idempotent: idle sessions resolve
   * `{ halted: false }` with no error. Discards pending inbox contents (D22).
   */
  halt(): Promise<{ halted: boolean }> {
    return Promise.resolve(this.runtime.halt(this.id));
  }

  /**
   * Patch session meta between turns — config and/or metadata (D26). Applied
   * at the next turn start; a running turn's config stays locked (D14).
   */
  update(patch: {
    config?: SessionConfig;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    return this.runtime.update(this.id, patch);
  }

  /**
   * Copy a history prefix under a new session id (D15 / ADR-0004).
   * Omit `atMessageId` to copy the full transcript. The original is
   * untouched; the fork is a ready Session (composable: `fork().run(...)`).
   * Rejects {@link SessionBusyError} while a turn is running.
   */
  async fork(opts?: { atMessageId?: string }): Promise<Session> {
    const id = await this.runtime.whileIdle(this.id, () =>
      this.lifecycle.fork(this.id, opts?.atMessageId),
    );
    return new Session(id, this.lifecycle, this.runtime);
  }

  /** The full append-only Transcript, every record in order. */
  async transcript(): Promise<TranscriptRecord[]> {
    const { records } = await this.lifecycle.load(this.id);
    return records;
  }

  /**
   * On-demand compaction (UI compact button / `/compact`). Ignores the
   * automatic threshold; appends a marker when there is history older than the
   * verbatim tail. Rejects {@link SessionBusyError} while a turn is running.
   * Works even when agent `compaction` was omitted (auto stays off).
   */
  compact(opts?: CompactOptions): Promise<CompactResult> {
    return this.runtime.compact(this.id, opts);
  }
}
