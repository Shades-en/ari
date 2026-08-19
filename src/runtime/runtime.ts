import { randomUUID } from 'node:crypto';

import { AgentClosedError } from '../errors.js';
import { ProviderGateway } from '../provider/gateway.js';
import { ModelRegistry } from '../provider/model-registry.js';
import { ToolRegistry } from '../tools/registry.js';

import { ActiveTurnRegistry } from './active-turn-registry.js';
import { CompactionGovernor } from './compaction/governor.js';
import { runManualCompact } from './compaction/manual.js';
import { SummarizeCompaction } from './compaction/strategy.js';
import { ConfigResolver } from './config-resolver.js';
import { runUntilIdle } from './drain-queue.js';
import { EventChannel } from './event-channel.js';
import { StepExecutor } from './step-executor.js';
import { toUserRecord } from './transcript-records.js';
import { TranscriptWriter } from './transcript-writer.js';

import type { RuntimeConfig } from './runtime-config.js';
import type { SessionMeta, SessionStore } from '../store/types.js';
import type {
  CompactOptions,
  CompactResult,
  SessionConfig,
  TranscriptRecord,
  TurnHandle,
  UserMessageInput,
} from '../types/index.js';

/**
 * Agent-scoped loop entry (D28): store, registries, defaults, active-turn
 * registry, and the turn loop (including DrainQueue — D22).
 */
export class Runtime {
  private readonly resolver: ConfigResolver;
  private readonly steps: StepExecutor;
  private readonly compaction: CompactionGovernor;
  private readonly turns = new ActiveTurnRegistry();
  private closed = false;

  constructor(
    private readonly store: SessionStore,
    config: RuntimeConfig,
  ) {
    const models = new ModelRegistry(config.models, config.defaultModel);
    const tools = new ToolRegistry(config.tools ?? {});
    const gateway = new ProviderGateway(config.maxRetries);
    // Serializable defaults only — instructions (string or callback) resolve
    // separately so a callback is never folded into session selections.
    const defaults: SessionConfig = {
      model: config.defaultModel,
      ...(config.maxSteps !== undefined ? { maxSteps: config.maxSteps } : {}),
      ...(config.compaction !== undefined
        ? { compaction: config.compaction }
        : {}),
      ...(config.modelParams !== undefined
        ? { modelParams: config.modelParams }
        : {}),
    };
    this.resolver = new ConfigResolver(
      store,
      models,
      tools,
      defaults,
      config.instructions,
    );
    this.steps = new StepExecutor(gateway, tools);
    this.compaction = new CompactionGovernor(new SummarizeCompaction(gateway));
  }

  /**
   * Start a turn. Resolves at turn-started (D27); ConfigError / SessionBusy
   * reject before any event. Turn overrides write back to meta after claim.
   */
  async start(
    sessionId: string,
    records: TranscriptRecord[],
    message: UserMessageInput,
    meta: SessionMeta,
    turnConfig?: SessionConfig,
  ): Promise<TurnHandle> {
    if (this.closed) throw new AgentClosedError();

    const resolved = this.resolver.resolve(meta, turnConfig);
    const turnId = randomUUID();
    const channel = new EventChannel();
    const writer = new TranscriptWriter(this.store, sessionId);

    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Avoid unhandled rejection if nobody awaits `done` (close drains it).
    done.catch(() => undefined);
    const { abort, inbox } = this.turns.claim(sessionId, done);

    try {
      if (turnConfig !== undefined) {
        await this.resolver.persist(sessionId, resolved.selections);
      }
    } catch (error) {
      this.turns.release(sessionId);
      release();
      throw error;
    }

    const userRecord = toUserRecord(message, turnId);
    channel.emit({ type: 'turn-started', sessionId, turnId });
    writer.beginUserPersist(userRecord);

    const result = runUntilIdle({
      sessionId,
      turnId,
      channel,
      writer,
      inbox,
      context: [...records, userRecord],
      resolved,
      metadata: meta.metadata ?? {},
      abortSignal: abort.signal,
      steps: this.steps,
      compaction: this.compaction,
      /** Prior-turn watermark — overflow emergency compact at turn start (D7). */
      watermark: meta.watermark,
      resolver: this.resolver,
      store: this.store,
    }).finally(() => {
      this.turns.release(sessionId);
      release();
    });
    result.catch(() => undefined);

    return {
      turnId,
      events: channel.events,
      result,
      halt: () => Promise.resolve(this.halt(sessionId)),
    };
  }

  steer(
    sessionId: string,
    message: UserMessageInput,
  ): Promise<{ messageId: string }> {
    // Defer so sync throws become rejections (not call-site throws).
    return Promise.resolve().then(() => this.turns.steer(sessionId, message));
  }

  queue(
    sessionId: string,
    message: UserMessageInput,
    config?: SessionConfig,
  ): Promise<{ messageId: string }> {
    return Promise.resolve().then(() =>
      this.turns.queue(sessionId, message, config),
    );
  }

  update(
    sessionId: string,
    patch: { config?: SessionConfig; metadata?: Record<string, unknown> },
  ): Promise<void> {
    return this.resolver.update(sessionId, patch);
  }

  /**
   * On-demand compaction between turns. Ignores the automatic threshold; works
   * even when agent `compaction` was omitted (auto stays off). Busy sessions
   * reject with {@link SessionBusyError}.
   */
  compact(sessionId: string, opts?: CompactOptions): Promise<CompactResult> {
    return runManualCompact({
      closed: this.closed,
      sessionId,
      opts,
      store: this.store,
      turns: this.turns,
      resolver: this.resolver,
      compaction: this.compaction,
    });
  }

  /**
   * Run session-data work only when idle (fork). Same occupancy as compact.
   */
  async whileIdle<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    if (this.closed) throw new AgentClosedError();
    return this.turns.withHold(sessionId, work);
  }

  halt(sessionId: string): { halted: boolean } {
    return this.turns.halt(sessionId);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.turns.haltAll();
    await this.turns.drain();
  }
}
