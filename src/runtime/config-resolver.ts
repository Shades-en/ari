import { ConfigError, SessionNotFoundError } from '../errors.js';

import type { ModelRegistry } from '../provider/model-registry.js';
import type { SessionMeta, SessionStore } from '../store/types.js';
import type { ToolRegistry } from '../tools/registry.js';
import type {
  Instructions,
  InstructionsContext,
  ModelParams,
  SessionConfig,
} from '../types.js';
import type { LanguageModel, ToolSet } from 'ai';

/** Turn-ready config: selections resolved against agent registries (D14). */
export interface ResolvedTurnConfig {
  model: LanguageModel;
  modelName: string;
  instructions?: string;
  tools: ToolSet;
  maxSteps?: number;
  modelParams?: ModelParams;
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
      // Validate against registries before writing.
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

/** Shallow session-config merge; `modelParams` / `providerOptions` layer deeper. */
export function mergeSessionConfig(
  base?: SessionConfig,
  overlay?: SessionConfig,
): SessionConfig {
  if (base === undefined && overlay === undefined) return {};
  const modelParams = mergeModelParams(base?.modelParams, overlay?.modelParams);
  return {
    ...base,
    ...overlay,
    ...modelParams,
  };
}

function mergeModelParams(
  ...layers: (ModelParams | undefined)[]
): { modelParams?: ModelParams } {
  let merged: ModelParams | undefined;
  for (const layer of layers) {
    if (layer === undefined) continue;
    const providerOptions = mergeProviderOptions(
      merged?.providerOptions,
      layer.providerOptions,
    );
    const next: ModelParams = { ...merged, ...layer };
    if (providerOptions !== undefined) next.providerOptions = providerOptions;
    else delete next.providerOptions;
    merged = next;
  }
  return merged !== undefined ? { modelParams: merged } : {};
}

/** Per-provider shallow merge so layered openai/anthropic bags accumulate. */
function mergeProviderOptions(
  base?: Record<string, Record<string, unknown>>,
  overlay?: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> | undefined {
  if (base === undefined && overlay === undefined) return undefined;
  const keys = new Set([
    ...Object.keys(base ?? {}),
    ...Object.keys(overlay ?? {}),
  ]);
  const out: Record<string, Record<string, unknown>> = {};
  for (const key of keys) {
    out[key] = { ...base?.[key], ...overlay?.[key] };
  }
  return out;
}
