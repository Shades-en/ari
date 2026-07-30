import { ConfigError } from '../errors.js';

import type { LanguageModel } from 'ai';

/**
 * Resolves the default model instance from the name registry (D20).
 * #18 grows this into a full ModelRegistry with per-turn lookup by name.
 */
export function resolveDefaultModel(
  models: Record<string, LanguageModel>,
  defaultModel: string,
): LanguageModel {
  if (Object.keys(models).length === 0) {
    throw new ConfigError('at least one model must be registered');
  }
  const model = models[defaultModel];
  if (model === undefined) {
    throw new ConfigError(`defaultModel not registered: ${defaultModel}`);
  }
  return model;
}
