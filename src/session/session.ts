import type { SessionLifecycle } from './lifecycle.js';
import type { Runtime } from '../runtime/runtime.js';
import type {
  SessionConfig,
  TranscriptRecord,
  TurnHandle,
  TurnResult,
  UserMessageInput,
} from '../types.js';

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

  /** Starts a Turn. Resolves at turn-started; rejects with typed errors before any event (D27). */
  async run(message: UserMessageInput): Promise<TurnHandle> {
    // One store read on the latency-critical path (D6); typed failures
    // reject here, before any event exists (D27).
    const { meta, records } = await this.lifecycle.load(this.id);
    return this.runtime.start(this.id, records, message, meta.config ?? {});
  }

  /**
   * Non-streaming sugar (D10): `run` then await `handle.result`. Same loop —
   * no separate execution path. Use `run` when you need events / halt.
   */
  async complete(message: UserMessageInput): Promise<TurnResult> {
    const handle = await this.run(message);
    return handle.result;
  }

  /**
   * Join the running turn at the next Checkpoint (D4). Rejects with
   * {@link NoActiveTurnError} when idle. After the last checkpoint, accepted
   * steers convert to queue so they are not lost.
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

  /** The full append-only Transcript, every record in order. */
  async transcript(): Promise<TranscriptRecord[]> {
    const { records } = await this.lifecycle.load(this.id);
    return records;
  }
}
