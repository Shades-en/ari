import { ConfigError, SessionNotFoundError } from '../errors.js';

import { mergeSessionConfig } from './config-merge.js';

import type { CompactionPolicy } from './compaction/governor.js';
import type { ModelRegistry } from '../provider/model-registry.js';
import type { SessionMeta, SessionStore } from '../store/types.js';
import type { ToolRegistry } from '../tools/registry.js';
import type {
  CompactionConfig,
  Instructions,
  InstructionsContext,
  ModelParams,
  SessionConfig,
} from '../types/index.js';
import type { LanguageModel, ToolSet } from 'ai';

export { mergeSessionConfig } from './config-merge.js';

/** 80% of a common 128k window — consumers should tune to their model (D7). */
const DEFAULT_COMPACTION_THRESHOLD = 102_400;
const DEFAULT_VERBATIM_TAIL = 10;

/** Turn-ready config: selections resolved against agent registries (D14). */
export interface ResolvedTurnConfig {
  model: LanguageModel;
  modelName: string;
  instructions?: string;
  tools: ToolSet;
  maxSteps?: number;
  modelParams?: ModelParams;
  /** Present when agent/session selected a compaction policy. */
  compaction?: CompactionPolicy;
  /** Session selections after turn patch — written to meta when persisting. */
  selections: SessionConfig;
}

/**
 * Precedence merge + registry lookup + meta write-back at turn start (D14/D26).
 * Effective = agent defaults ◃ session meta ◃ turn override; last write wins.
 * Agent instruction callbacks are code — never folded into session selections.
 */
export class ConfigResolver {
  constructor(
    private readonly store: SessionStore,
    private readonly models: ModelRegistry,
    private readonly tools: ToolRegistry,
    private readonly defaults: SessionConfig,
    private readonly agentInstructions?: Instructions,
  ) {}

  /**
   * Validate + resolve for a turn. Does not write — call {@link persist} after
   * the busy-check succeeds so a rejected busy run does not patch meta.
   */
  resolve(
    meta: SessionMeta,
    turnConfig?: SessionConfig,
  ): ResolvedTurnConfig {
    const selections = mergeSessionConfig(meta.config, turnConfig);
    const effective = mergeSessionConfig(this.defaults, selections);

    const modelName = effective.model;
    if (modelName === undefined) {
      throw new ConfigError(
        'no model selected (set defaultModel or config.model)',
      );
    }
    const model = this.models.resolve(modelName);
    const tools = this.tools.toProviderTools(effective.tools);
    const instructions = this.resolveInstructions(meta, selections);
    const compaction = this.resolveCompaction(effective.compaction, modelName);

    return {
      model,
      modelName,
      tools,
      selections,
      ...(instructions !== undefined ? { instructions } : {}),
      ...(effective.maxSteps !== undefined
        ? { maxSteps: effective.maxSteps }
        : {}),
      ...(effective.modelParams !== undefined
        ? { modelParams: effective.modelParams }
        : {}),
      ...(compaction !== undefined ? { compaction } : {}),
    };
  }

  /**
   * Resolve compaction when any layer selected a policy. Threshold is absolute
   * input-tokens; summarizer model falls back to the session model (D7/D8).
   */
  private resolveCompaction(
    config: CompactionConfig | undefined,
    sessionModelName: string,
  ): CompactionPolicy | undefined {
    if (config === undefined) return undefined;
    return this.policyFrom(config, sessionModelName);
  }

  /**
   * Policy for on-demand `session.compact()` — always available. Uses session
   * / agent compaction knobs when set; otherwise session model + defaults.
   */
  resolveManualCompaction(
    meta: SessionMeta,
    opts?: { verbatimTail?: number },
  ): CompactionPolicy {
    const selections = meta.config ?? {};
    const effective = mergeSessionConfig(this.defaults, selections);
    const modelName = effective.model;
    if (modelName === undefined) {
      throw new ConfigError(
        'no model selected (set defaultModel or config.model)',
      );
    }
    const policy = this.policyFrom(effective.compaction ?? {}, modelName);
    if (opts?.verbatimTail !== undefined) {
      return { ...policy, verbatimTail: opts.verbatimTail };
    }
    return policy;
  }

  private policyFrom(
    config: CompactionConfig,
    sessionModelName: string,
  ): CompactionPolicy {
    const name = config.model ?? sessionModelName;
    return {
      threshold: config.threshold ?? DEFAULT_COMPACTION_THRESHOLD,
      verbatimTail: config.verbatimTail ?? DEFAULT_VERBATIM_TAIL,
      model: this.models.resolve(name),
    };
  }

  /** Write session selections (not agent defaults) back to meta (D14). */
  async persist(sessionId: string, selections: SessionConfig): Promise<void> {
    await this.store.patchMeta(sessionId, { config: selections });
  }

  /** Patch meta between turns — config and/or metadata (D26). */
  async update(
    sessionId: string,
    patch: { config?: SessionConfig; metadata?: Record<string, unknown> },
  ): Promise<void> {
    const meta = await this.store.getMeta(sessionId);
    if (meta === null) throw new SessionNotFoundError(sessionId);

    const next: {
      config?: SessionConfig;
      metadata?: Record<string, unknown>;
    } = {};
    if (patch.config !== undefined) {
      const selections = mergeSessionConfig(meta.config, patch.config);
      this.resolve({ ...meta, config: selections }, undefined);
      next.config = selections;
    }
    if (patch.metadata !== undefined) {
      next.metadata = { ...meta.metadata, ...patch.metadata };
    }
    if (Object.keys(next).length === 0) return;
    await this.store.patchMeta(sessionId, next);
  }

  /**
   * Session/turn string wins; else agent string; else agent callback with ctx.
   */
  private resolveInstructions(
    meta: SessionMeta,
    selections: SessionConfig,
  ): string | undefined {
    if (selections.instructions !== undefined) return selections.instructions;
    if (this.agentInstructions === undefined) return undefined;
    if (typeof this.agentInstructions === 'string') {
      return this.agentInstructions;
    }
    const ctx: InstructionsContext = {
      sessionId: meta.id,
      userId: meta.userId,
      metadata: meta.metadata ?? {},
      config: selections,
    };
    return this.agentInstructions(ctx);
  }
}
