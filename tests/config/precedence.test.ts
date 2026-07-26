import { describe, expect, it } from 'vitest';

import { createAgent, memorySessionStore } from '../../src/index.js';
import { scriptedModel } from '../helpers/mock-model.js';

/** Prompt payload as JSON — includes the system message when present. */
function promptJson(model: ReturnType<typeof scriptedModel>): string {
  return JSON.stringify(model.doStreamCalls[0]?.prompt);
}

describe('config precedence (D14 skeleton)', () => {
  it('uses agent default instructions when the session has none', async () => {
    const model = scriptedModel({ text: ['ok'] });
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      instructions: 'agent-default',
    });

    const session = await agent.createSession();
    await session.complete('hi');

    expect(promptJson(model)).toContain('agent-default');
  });

  it('session config overrides agent defaults', async () => {
    const model = scriptedModel({ text: ['ok'] });
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      instructions: 'agent-default',
    });

    const session = await agent.createSession({
      config: { instructions: 'session-override' },
    });
    await session.complete('hi');

    const prompt = promptJson(model);
    expect(prompt).toContain('session-override');
    expect(prompt).not.toContain('agent-default');
  });

  it('does not send a system message when instructions are unset on agent and session', async () => {
    const model = scriptedModel({ text: ['ok'] });
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
    });

    const session = await agent.createSession();
    await session.complete('hi');

    expect(promptJson(model)).not.toContain('"role":"system"');
  });
});
