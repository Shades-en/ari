import { ConfigError } from '../errors.js';

import type { LanguageModel } from 'ai';

/**
 * Name → LanguageModel registry (D20). Sessions store names; this holds the
 * instances. Resolved at turn start — unknown names are {@link ConfigError}.
 * `defaultModel` is validated at construction (boot).
 */
export class ModelRegistry {
  constructor(
    private readonly models: Record<string, LanguageModel>,
    defaultModel: string,
  ) {
    if (Object.keys(models).length === 0) {
      throw new ConfigError('at least one model must be registered');
    }
    if (models[defaultModel] === undefined) {
      throw new ConfigError(`defaultModel not registered: ${defaultModel}`);
    }
  }

  resolve(name: string): LanguageModel {
    const model = this.models[name];
    if (model === undefined) {
      throw new ConfigError(`model not registered: ${name}`);
    }
    return model;
  }
}
