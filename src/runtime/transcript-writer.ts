import type { SessionStore } from '../store/types.js';
import type { TokenUsage, TranscriptRecord } from '../types.js';

/**
 * Write-per-step persistence (D5/D6): the user message persist is *started*
 * without blocking the model call, and awaited before the step's records are
 * appended so the Transcript stays ordered. Crash loses at most one step.
 */
export class TranscriptWriter {
  private userPersist: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: SessionStore,
    private readonly sessionId: string,
  ) {}

  /** Fire-and-track: starts the write, does not block the caller (D6). */
  beginUserPersist(record: TranscriptRecord): void {
    this.userPersist = this.store.append(this.sessionId, [record]);
    // Failures resurface at the appendStep await; avoid an unhandled rejection
    // in the window between now and then.
    this.userPersist.catch(() => undefined);
  }

  /** Awaits the pending user persist, then appends the step's records + watermark. */
  async appendStep(
    records: TranscriptRecord[],
    watermark: TokenUsage,
  ): Promise<void> {
    await this.userPersist;
    await this.store.append(this.sessionId, records);
    await this.store.patchMeta(this.sessionId, { watermark });
  }

  /** Ensures the user record landed even when the step itself failed. */
  async settle(): Promise<void> {
    await this.userPersist;
  }
}
