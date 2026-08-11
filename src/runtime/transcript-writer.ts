import { AriError, toSessionStoreError } from '../errors.js';

import { toAssistantRecord } from './transcript-records.js';

import type { SessionStore } from '../store/types.js';
import type { TokenUsage, TranscriptRecord } from '../types/index.js';

/**
 * Write-per-step persistence (D5/D6): the user message persist is *started*
 * without blocking the model call, and awaited before the step's records are
 * appended so the Transcript stays ordered. Crash loses at most one step.
 * Store failures fail fast as SessionStoreError (D16.3).
 */
export class TranscriptWriter {
  private userPersist: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: SessionStore,
    private readonly sessionId: string,
  ) {}

  /** Fire-and-track: starts the write, does not block the caller (D6). */
  beginUserPersist(record: TranscriptRecord): void {
    this.userPersist = this.write(() =>
      this.store.append(this.sessionId, [record]),
    );
    // Failures resurface at the appendStep await; avoid an unhandled rejection
    // in the window between now and then.
    this.userPersist.catch(() => undefined);
  }

  /** Awaits the pending user persist, then appends records and the watermark. */
  async appendStep(
    records: TranscriptRecord[],
    watermark: TokenUsage,
  ): Promise<void> {
    await this.userPersist;
    await this.write(async () => {
      await this.store.append(this.sessionId, records);
      await this.store.patchMeta(this.sessionId, { watermark });
    });
  }

  /** Append transcript records without touching the watermark (steered msgs). */
  async appendRecords(records: TranscriptRecord[]): Promise<void> {
    if (records.length === 0) return;
    await this.userPersist;
    await this.write(() => this.store.append(this.sessionId, records));
  }

  /**
   * Persist a partial assistant message marked interrupted (D3) — mid-stream
   * or mid-tools halt. Also appends it to the in-memory context projection.
   */
  async appendInterrupted(
    turnId: string,
    context: TranscriptRecord[],
    outcome: {
      text: string;
      reasoning: string;
      toolCalls: {
        toolCallId: string;
        toolName: string;
        input: unknown;
      }[];
      usage: TokenUsage;
    },
  ): Promise<void> {
    const assistant = toAssistantRecord(turnId, outcome, { interrupted: true });
    context.push(assistant);
    await this.appendStep([assistant], outcome.usage);
  }

  /** Ensures the user record landed even when the step itself failed. */
  async settle(): Promise<void> {
    await this.userPersist;
  }

  private async write(op: () => Promise<void>): Promise<void> {
    try {
      await op();
    } catch (error) {
      if (error instanceof AriError) throw error;
      throw toSessionStoreError(error);
    }
  }
}
