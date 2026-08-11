import type { Tool } from '../tools/define-tool.js';
import type { CompactionConfig, Instructions, ModelParams } from '../types/index.js';
import type { LanguageModel } from 'ai';

/**
 * Agent-boot inputs for {@link Runtime} (D28): code registries + serializable
 * defaults. Session selections arrive later on `start()`, not here (D14).
 * `instructions` may be a callback — agent code, never written to session meta.
 */
export interface RuntimeConfig {
  models: Record<string, LanguageModel>;
  defaultModel: string;
  tools?: Record<string, Tool>;
  instructions?: Instructions;
  maxSteps?: number;
  compaction?: CompactionConfig;
  modelParams?: ModelParams;
  /** AI SDK provider retries; default 2 when omitted (D16.2). */
  maxRetries?: number;
}
