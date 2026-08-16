import { randomUUID } from 'node:crypto';

import { ConfigError, SessionNotFoundError } from '../errors.js';

import type { SessionMeta, SessionStore } from '../store/types.js';
import type { CreateSessionOptions, TranscriptRecord } from '../types/index.js';

export interface LoadedSession {
  meta: SessionMeta;
  records: TranscriptRecord[];
}

/**
 * Create/load/fork of session data (D12/D15/D25): create-vs-resume intent
 * is structural — `create` throws SessionAlreadyExistsError (via the
 * store's createMeta contract), `load` throws SessionNotFoundError. IDs
 * are minted here when the caller doesn't supply one (create and fork).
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

  /**
   * Prefix-copy under a minted id (D15). Existence is checked here so
   * `session(id).fork()` on an unknown id fails before any dest is written.
   */
  async fork(fromId: string, atMessageId?: string): Promise<string> {
    const { meta, records } = await this.load(fromId);
    const toId = randomUUID();
    if (atMessageId === undefined) {
      await this.store.copyPrefix(fromId, toId);
    } else {
      await this.store.copyPrefix(
        fromId,
        toId,
        resolveForkCut(records, atMessageId),
      );
    }
    // copyPrefix clones source meta (new id). Overwrite lineage so a
    // branch-of-a-branch does not inherit the source's forkedFrom.
    await this.store.patchMeta(toId, {
      forkedFrom: fromId,
      forkRoot: meta.forkRoot ?? fromId,
    });
    return toId;
  }
}

/**
 * Store cut for `fork({ atMessageId })`. Copies through that record, then
 * walks forward so a tool-call is never separated from its result (D8/D15).
 */
function resolveForkCut(
  records: TranscriptRecord[],
  atMessageId: string,
): string {
  const cut = records.findIndex((record) => record.id === atMessageId);
  if (cut === -1) {
    throw new ConfigError(`atMessageId not in transcript: ${atMessageId}`);
  }
  const through = records[extendThroughToolPair(records, cut)];
  if (through === undefined) {
    throw new ConfigError(`atMessageId not in transcript: ${atMessageId}`);
  }
  return through.id;
}

/** Include following tool results that complete tool-calls already in the prefix. */
function extendThroughToolPair(
  records: TranscriptRecord[],
  cut: number,
): number {
  const needed = unpairedToolCallIds(records.slice(0, cut + 1));
  let end = cut;
  while (end + 1 < records.length && needed.size > 0) {
    const next = records[end + 1];
    if (next?.kind !== 'message' || next.role !== 'tool') break;
    for (const part of next.parts) needed.delete(part.toolCallId);
    end += 1;
  }
  return end;
}

function unpairedToolCallIds(records: TranscriptRecord[]): Set<string> {
  const open = new Set<string>();
  for (const record of records) {
    if (record.kind !== 'message') continue;
    if (record.role === 'assistant') {
      for (const part of record.parts) {
        if (part.type === 'tool-call') open.add(part.toolCallId);
      }
    } else if (record.role === 'tool') {
      for (const part of record.parts) open.delete(part.toolCallId);
    }
  }
  return open;
}
