import { SessionAlreadyExistsError, SessionNotFoundError } from '../errors.js';

import type { SessionMeta, SessionMetaPatch, SessionStore } from './types.js';
import type { TranscriptRecord } from '../types/index.js';

interface StoredSession {
  meta: SessionMeta;
  records: TranscriptRecord[];
}

/**
 * In-memory SessionStore adapter — the test/dev adapter proving the seam
 * (D18/D23). Implements the full port; a Redis adapter lands in its own
 * ticket and both must pass the same contract suite.
 */
class MemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, StoredSession>();

  private get(id: string): StoredSession {
    const session = this.sessions.get(id);
    if (!session) throw new SessionNotFoundError(id);
    return session;
  }

  createMeta(meta: SessionMeta): Promise<void> {
    if (this.sessions.has(meta.id)) {
      return Promise.reject(new SessionAlreadyExistsError(meta.id));
    }
    this.sessions.set(meta.id, { meta: structuredClone(meta), records: [] });
    return Promise.resolve();
  }

  getMeta(id: string): Promise<SessionMeta | null> {
    const session = this.sessions.get(id);
    return Promise.resolve(session ? structuredClone(session.meta) : null);
  }

  patchMeta(id: string, patch: SessionMetaPatch): Promise<void> {
    const session = this.get(id);
    session.meta = { ...session.meta, ...structuredClone(patch) };
    return Promise.resolve();
  }

  append(id: string, records: TranscriptRecord[]): Promise<void> {
    const session = this.get(id);
    session.records.push(...structuredClone(records));
    return Promise.resolve();
  }

  read(id: string): Promise<TranscriptRecord[]> {
    return Promise.resolve(structuredClone(this.get(id).records));
  }

  copyPrefix(
    from: string,
    to: string,
    throughRecordId?: string,
  ): Promise<void> {
    const source = this.get(from);
    if (this.sessions.has(to)) {
      return Promise.reject(new SessionAlreadyExistsError(to));
    }
    let records = source.records;
    if (throughRecordId !== undefined) {
      const cut = records.findIndex((record) => record.id === throughRecordId);
      records = cut === -1 ? records : records.slice(0, cut + 1);
    }
    this.sessions.set(to, {
      meta: { ...structuredClone(source.meta), id: to },
      records: structuredClone(records),
    });
    return Promise.resolve();
  }

  touch(): Promise<void> {
    return Promise.resolve();
  }
}

/** Public factory — the class stays an internal adapter (D23). */
export function memorySessionStore(): SessionStore {
  return new MemorySessionStore();
}
