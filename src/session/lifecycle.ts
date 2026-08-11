import { randomUUID } from 'node:crypto';

import { SessionNotFoundError } from '../errors.js';

import type { SessionMeta, SessionStore } from '../store/types.js';
import type { CreateSessionOptions, TranscriptRecord } from '../types/index.js';

export interface LoadedSession {
  meta: SessionMeta;
  records: TranscriptRecord[];
}

/**
 * Create/load of session data (D12/D25): create-vs-resume intent is
 * structural — `create` throws SessionAlreadyExistsError (via the store's
 * createMeta contract), `load` throws SessionNotFoundError. IDs are minted
 * here when the caller doesn't supply one.
 */
export class SessionLifecycle {
  constructor(private readonly store: SessionStore) {}

  async create(options: CreateSessionOptions = {}): Promise<string> {
    const id = options.sessionId ?? randomUUID();
    // Absent userId → session id (guest). Ari never interprets userId (D13);
    // the convention lets consumers treat "userId === sessionId" as anonymous.
    const meta: SessionMeta = {
      id,
      createdAt: new Date().toISOString(),
      userId: options.userId ?? id,
      ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
      ...(options.config !== undefined ? { config: options.config } : {}),
    };
    await this.store.createMeta(meta);
    return id;
  }

  async load(id: string): Promise<LoadedSession> {
    const meta = await this.store.getMeta(id);
    if (meta === null) throw new SessionNotFoundError(id);
    const records = await this.store.read(id);
    return { meta, records };
  }
}
