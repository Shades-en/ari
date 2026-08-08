import type { Tool } from '../tools/define-tool.js';
import type { LanguageModel } from 'ai';

/**
 * Agent-boot inputs for {@link Runtime} (D28): code registries + serializable
 * defaults. Session selections arrive later on `start()`, not here (D14).
 */
export interface RuntimeConfig {
  models: Record<string, LanguageModel>;
  defaultModel: string;
  tools?: Record<string, Tool>;
  instructions?: string;
  maxSteps?: number;
  /** AI SDK provider retries; default 2 when omitted (D16.2). */
  maxRetries?: number;
}
