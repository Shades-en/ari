import { randomUUID } from 'node:crypto';

import {
  AgentClosedError,
  SessionBusyError,
  SessionNotFoundError,
} from '../errors.js';

import { TranscriptWriter } from './transcript-writer.js';

import type { ActiveTurnRegistry } from './active-turn-registry.js';
import type { CompactionGovernor } from './compaction-governor.js';
import type { ConfigResolver } from './config-resolver.js';
import type { SessionStore } from '../store/types.js';
import type { CompactOptions, CompactResult } from '../types/index.js';

/** On-demand compaction between turns (UI compact / `/compact`). */
export async function runManualCompact(args: {
  closed: boolean;
  sessionId: string;
  opts: CompactOptions | undefined;
  store: SessionStore;
  turns: ActiveTurnRegistry;
  resolver: ConfigResolver;
  compaction: CompactionGovernor;
}): Promise<CompactResult> {
  if (args.closed) throw new AgentClosedError();
  if (args.turns.isBusy(args.sessionId)) {
    throw new SessionBusyError(args.sessionId);
  }
  const meta = await args.store.getMeta(args.sessionId);
  if (meta === null) throw new SessionNotFoundError(args.sessionId);

  const records = await args.store.read(args.sessionId);
  const policy = args.resolver.resolveManualCompaction(meta, args.opts);
  const writer = new TranscriptWriter(args.store, args.sessionId);
  const outcome = await args.compaction.forceCompact({
    turnId: randomUUID(),
    writer,
    context: [...records],
    watermark: meta.watermark,
    policy,
    abortSignal: new AbortController().signal,
    softFail: false,
  });
  if (outcome.marker === undefined) return { compacted: false };
  return { compacted: true, marker: outcome.marker };
}
