import { randomUUID } from 'node:crypto';

import type { SessionConfig, UserMessageInput } from '../types/index.js';

/** One mid-turn message held in the Inbox (steer or queue). */
export interface InboxMessage {
  messageId: string;
  message: UserMessageInput;
  config?: SessionConfig;
}

/**
 * Per-session command inbox (ADR-0002 / D2/D4). Callers write at any time;
 * the loop reads steers only at Checkpoints and queued messages at DrainQueue.
 * After {@link sealAbsorb}, further steers convert to queue so late input is
 * never lost (issue #16).
 */
export class Inbox {
  private steers: InboxMessage[] = [];
  private queued: InboxMessage[] = [];
  /** True once no further checkpoints remain for the current turn. */
  private absorbSealed = false;

  steer(message: UserMessageInput): { messageId: string } {
    const messageId = randomUUID();
    const entry: InboxMessage = { messageId, message };
    if (this.absorbSealed) this.queued.push(entry);
    else this.steers.push(entry);
    return { messageId };
  }

  queue(
    message: UserMessageInput,
    config?: SessionConfig,
  ): { messageId: string } {
    const messageId = randomUUID();
    this.queued.push({
      messageId,
      message,
      ...(config !== undefined ? { config } : {}),
    });
    return { messageId };
  }

  /** Pending steers → queue; further {@link steer} writes go to queue. */
  sealAbsorb(): void {
    this.absorbSealed = true;
    if (this.steers.length > 0) {
      this.queued.push(...this.steers);
      this.steers = [];
    }
  }

  /** Open a fresh absorb window for a successor turn (DrainQueue). */
  resetAbsorb(): void {
    this.absorbSealed = false;
  }

  /** Drain steered messages at a Checkpoint. */
  takeSteers(): InboxMessage[] {
    const out = this.steers;
    this.steers = [];
    return out;
  }

  /** Front queued message without removing — DrainQueue loads meta before take. */
  peekNextQueued(): InboxMessage | undefined {
    return this.queued[0];
  }

  takeNextQueued(): InboxMessage | undefined {
    return this.queued.shift();
  }

  /** Halt discards everything pending (D22 — stop means stop). */
  discard(): void {
    this.steers = [];
    this.queued = [];
  }
}
