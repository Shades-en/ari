import { AriError } from '../errors.js';

import type { AriEvent } from '../types/index.js';

/**
 * Buffered, non-lossy event channel behind the turn handle (D10).
 *
 * Producer (Runtime) pushes via {@link emit} / {@link close}; consumer reads via
 * `for await (const e of handle.events)`. The turn never waits on the consumer.
 *
 * Wait/notify: when the consumer has drained the buffer but the turn is still
 * open, it parks on a Promise whose `resolve` is stashed in {@link notify}.
 * The next {@link emit} or {@link close} calls {@link wake}, which resolves that
 * Promise so the consumer can drain again (or exit if closed).
 *
 * Invariants (class-diagram.md, "Interface invariants"):
 * - Events are buffered from turn start; a late iterator replays everything.
 * - Single iteration: a second `[Symbol.asyncIterator]()` call throws.
 * - Iteration is optional — the loop never blocks on a slow/absent consumer.
 */
export class EventChannel {
  /** All events for this turn, in order. Not spliced as they are yielded (replay). */
  private readonly buffer: AriEvent[] = [];
  /** After close, no further emits; iterator may exit once caught up. */
  private closed = false;
  /** handle.events may be iterated only once. */
  private iterated = false;
  /**
   * Resolve fn of the consumer's parked Promise, or undefined if nobody is
   * waiting (e.g. events arrived before `for await` started — wake is a no-op).
   */
  private notify: (() => void) | undefined;

  emit(event: AriEvent): void {
    this.buffer.push(event);
    this.wake();
  }

  /** End of stream — must wake so a parked consumer can see closed and return. */
  close(): void {
    this.closed = true;
    this.wake();
  }

  /**
   * Lazy iterable: constructing the handle only grabs this getter. `iterate()`
   * starts when the caller begins `for await`.
   */
  get events(): AsyncIterable<AriEvent> {
    return {
      [Symbol.asyncIterator]: () => {
        if (this.iterated) {
          throw new AriError(
            'events-already-consumed',
            'handle.events can only be iterated once',
          );
        }
        this.iterated = true;
        return this.iterate();
      },
    };
  }

  /** Unpark the consumer if it is waiting for the next emit/close. */
  private wake(): void {
    const notify = this.notify;
    this.notify = undefined; // one-shot; next park installs a new resolve
    notify?.();
  }

  private async *iterate(): AsyncGenerator<AriEvent> {
    let index = 0;
    for (;;) {
      // Drain everything buffered so far (including pre-subscribe replay).
      while (index < this.buffer.length) {
        const event = this.buffer[index];
        index += 1;
        if (event) yield event;
      }
      // Caught up: if producer is done, end for-await; else sleep until wake.
      if (this.closed) return;
      await new Promise<void>((resolve) => {
        this.notify = resolve;
      });
    }
  }
}
