import type { SessionConfig, TokenUsage, TranscriptRecord } from '../types/index.js';

/** Session metadata held by the store, separate from the transcript records. */
export interface SessionMeta {
  id: string;
  createdAt: string;
  /** Opaque identity. Defaults to session id at create (guest convention). */
  userId: string;
  metadata?: Record<string, unknown>;
  config?: SessionConfig;
  watermark?: TokenUsage;
}

export type SessionMetaPatch = Partial<Omit<SessionMeta, 'id' | 'createdAt'>>;

/**
 * The one public persistence port (class-diagram.md D21/D23). Append-only by
 * construction: there is no replace or delete operation (ADR-0003/0004).
 * Persistence *policy* (write-per-step timing, watermark bookkeeping) lives
 * in ari, not in adapters — adapters stay dumb.
 */
export interface SessionStore {
  /** Throws SessionAlreadyExistsError for an existing id (D12). */
  createMeta(meta: SessionMeta): Promise<void>;
  getMeta(id: string): Promise<SessionMeta | null>;
  patchMeta(id: string, patch: SessionMetaPatch): Promise<void>;
  /** Ordered, atomic-per-call append of transcript records. */
  append(id: string, records: TranscriptRecord[]): Promise<void>;
  read(id: string): Promise<TranscriptRecord[]>;
  /** Fork mechanism (ADR-0004): copy a record prefix under a new session id. */
  copyPrefix(from: string, to: string, throughRecordId?: string): Promise<void>;
  /** TTL refresh; a no-op for stores without expiry. */
  touch(id: string): Promise<void>;
}
