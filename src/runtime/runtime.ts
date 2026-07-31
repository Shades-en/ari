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

import type { RuntimeConfig } from './runtime-config.js';
import type { SessionStore } from '../store/types.js';
import type {
  SessionConfig,
  TranscriptRecord,
  TurnHandle,
  UserMessageInput,
} from '../types.js';

/**
 * Agent-scoped loop entry (D28): store, provider gateway, tools, defaults,
 * active-turn registry, and the turn loop.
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
    );
    this.steps = new StepExecutor(this.gateway, this.tools);
  }

  /**
   * Start a turn. Emits turn-started and returns the handle synchronously
   * (session.run resolves then, D27); steps continue asynchronously.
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
    const effectiveSessionConfig: SessionConfig = {
      ...this.defaults,
      ...sessionConfig,
    };

    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    const abort = this.turns.claim(sessionId, done);

    const userRecord = toUserRecord(message, turnId);
    channel.emit({ type: 'turn-started', sessionId, turnId });
    writer.beginUserPersist(userRecord);

    const result = runTurnLoop({
      sessionId,
      turnId,
      channel,
      writer,
      contextRecords: [...records, userRecord],
      effectiveSessionConfig,
      abortSignal: abort.signal,
      steps: this.steps,
      tools: this.tools,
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

  /** Idempotent halt (D3): idle → false; running → abort + true. */
  halt(sessionId: string): { halted: boolean } {
    return this.turns.halt(sessionId);
  }

  /** Stop accepting turns; halt running ones and wait for Idle (issue #15). */
  async close(): Promise<void> {
    this.closed = true;
    this.turns.haltAll();
    await this.turns.drain();
  }
}
