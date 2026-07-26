import { describe, expect, it } from 'vitest';

import { ConfigError, createAgent, memorySessionStore } from '../../src/index.js';
import { scriptedModel } from '../helpers/mock-model.js';

describe('createAgent config validation', () => {
  it('throws ConfigError when defaultModel names an unregistered model', () => {
    expect(() =>
      createAgent({ models: { main: scriptedModel() }, defaultModel: 'missing' }),
    ).toThrow(ConfigError);
  });

  it('throws ConfigError when no models are registered', () => {
    expect(() => createAgent({ models: {}, defaultModel: 'main' })).toThrow(
      ConfigError,
    );
  });

  it('constructs an agent from a valid config', () => {
    const agent = createAgent({
      models: { main: scriptedModel() },
      defaultModel: 'main',
      store: memorySessionStore(),
    });
    expect(agent).toBeDefined();
    expect(typeof agent.createSession).toBe('function');
    expect(typeof agent.session).toBe('function');
  });
});
