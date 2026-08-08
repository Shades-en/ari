import { randomUUID } from 'node:crypto';

import { AgentClosedError } from '../errors.js';
import { ProviderGateway } from '../provider/gateway.js';
import { resolveDefaultModel } from '../provider/resolve-model.js';
import { ToolRegistry } from '../tools/registry.js';

import { ActiveTurnRegistry } from './active-turn-registry.js';
import { EventChannel } from './event-channel.js';
import { StepExecutor } from './step-executor.js';
import { toUserRecord } from './transcript-records.js';
import { TranscriptWriter } from './transcript-writer.js';
import { runTurnLoop } from './turn-loop.js';

import type { Inbox } from './inbox.js';
import type { RuntimeConfig } from './runtime-config.js';
import type { SessionStore } from '../store/types.js';
import type {
  SessionConfig,
  TranscriptRecord,
  TurnHandle,
  TurnResult,
  UserMessageInput,
} from '../types.js';

/**
 * Agent-scoped loop entry (D28): store, provider gateway, tools, defaults,
 * active-turn registry, and the turn loop (including DrainQueue — D22).
 */
export class Runtime {
  private readonly gateway: ProviderGateway;
  private readonly tools: ToolRegistry;
  private readonly defaults: SessionConfig;
  private readonly steps: StepExecutor;
  private readonly turns = new ActiveTurnRegistry();
  private closed = false;

  constructor(
    private readonly store: SessionStore,
    config: RuntimeConfig,
  ) {
    this.tools = new ToolRegistry(config.tools ?? {});
    this.defaults = {
      model: config.defaultModel,
      ...(config.instructions !== undefined
        ? { instructions: config.instructions }
        : {}),
      ...(config.maxSteps !== undefined ? { maxSteps: config.maxSteps } : {}),
    };
    this.gateway = new ProviderGateway(
      resolveDefaultModel(config.models, config.defaultModel),
      config.maxRetries,
    );
    this.steps = new StepExecutor(this.gateway, this.tools);
  }

  /**
   * Start a turn. Emits turn-started and returns the handle synchronously
   * (session.run resolves then, D27); steps continue asynchronously. `result`
   * resolves at Idle after queued turns drain (D22).
   */
  start(
    sessionId: string,
    records: TranscriptRecord[],
    message: UserMessageInput,
    sessionConfig: SessionConfig = {},
  ): TurnHandle {
    if (this.closed) throw new AgentClosedError();

    const turnId = randomUUID();
    const channel = new EventChannel();
    const writer = new TranscriptWriter(this.store, sessionId);

    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { abort, inbox } = this.turns.claim(sessionId, done);

    const userRecord = toUserRecord(message, turnId);
    channel.emit({ type: 'turn-started', sessionId, turnId });
    writer.beginUserPersist(userRecord);

    const result = this.runUntilIdle({
      sessionId,
      turnId,
      channel,
      writer,
      inbox,
      context: [...records, userRecord],
      sessionConfig,
      abortSignal: abort.signal,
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
    // then() so sync NoActiveTurnError becomes a rejection (not a throw).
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

  /** Idempotent halt (D3): idle → false; running → discard inbox + abort. */
  halt(sessionId: string): { halted: boolean } {
    return this.turns.halt(sessionId);
  }

  /** Stop accepting turns; halt running ones and wait for Idle (issue #15). */
  async close(): Promise<void> {
    this.closed = true;
    this.turns.haltAll();
    await this.turns.drain();
  }

  /** Run turns until the Inbox queue is empty — one handle, one Idle (D22). */
  private async runUntilIdle(args: {
    sessionId: string;
    turnId: string;
    channel: EventChannel;
    writer: TranscriptWriter;
    inbox: Inbox;
    context: TranscriptRecord[];
    sessionConfig: SessionConfig;
    abortSignal: AbortSignal;
  }): Promise<TurnResult> {
    let turnId = args.turnId;
    let last: TurnResult;

    for (;;) {
      const effective: SessionConfig = {
        ...this.defaults,
        ...args.sessionConfig,
      };
      try {
        last = await runTurnLoop({
          sessionId: args.sessionId,
          turnId,
          channel: args.channel,
          writer: args.writer,
          contextRecords: args.context,
          effectiveSessionConfig: effective,
          abortSignal: args.abortSignal,
          steps: this.steps,
          inbox: args.inbox,
        });
      } catch (error) {
        args.channel.close();
        throw error;
      }

      if (last.outcome === 'halted' || args.abortSignal.aborted) {
        args.inbox.discard();
        args.channel.close();
        return last;
      }

      const next = args.inbox.takeNextQueued();
      if (next === undefined) {
        args.channel.close();
        return last;
      }

      turnId = randomUUID();
      const userRecord = toUserRecord(next.message, turnId);
      userRecord.id = next.messageId;
      args.channel.emit({
        type: 'turn-started',
        sessionId: args.sessionId,
        turnId,
      });
      args.writer.beginUserPersist(userRecord);
      args.context.push(userRecord);
      if (next.config !== undefined) {
        args.sessionConfig = { ...args.sessionConfig, ...next.config };
      }
      args.inbox.resetAbsorb();
    }
  }
}
