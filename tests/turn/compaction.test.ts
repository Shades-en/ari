import { jsonSchema } from 'ai';
import { describe, expect, it } from 'vitest';

import {
  createAgent,
  defineTool,
  memorySessionStore,
  SessionStoreError,
} from '../../src/index.js';
import { scriptedModel } from '../helpers/mock-model.js';

import type { AriEvent, SessionStore } from '../../src/index.js';

async function collect(events: AsyncIterable<AriEvent>): Promise<AriEvent[]> {
  const out: AriEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

const emptyInput = jsonSchema<Record<string, never>>({
  type: 'object',
  properties: {},
  additionalProperties: false,
});

function pingTool(execute: () => unknown = () => ({ ok: true })) {
  return defineTool({
    description: 'Ping',
    input: emptyInput,
    effect: 'read',
    execute,
  });
}

/** Prompt messages from a mock model call (system + conversation). */
function promptOf(
  model: { doStreamCalls: { prompt: unknown }[] },
  callIndex: number,
): unknown[] {
  const call = model.doStreamCalls[callIndex];
  if (call === undefined) {
    throw new Error(`no doStream call ${String(callIndex)}`);
  }
  return call.prompt as unknown[];
}

function textOf(message: unknown): string {
  const m = message as { content: unknown };
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.content)) {
    return m.content
      .map((part) => {
        const p = part as { type?: string; text?: string };
        return p.type === 'text' ? (p.text ?? '') : '';
      })
      .join('');
  }
  return '';
}

describe('compaction — markers and derived context (D7/D8, ADR-0003)', () => {
  it('compacts at a checkpoint when watermark ≥ threshold; marker stays in transcript', async () => {
    const model = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'ping', input: {} }],
        usage: { input: 100, output: 5 },
      },
      // Summarization call (compaction model falls back to session model).
      { text: ['SUMMARY of early turns'], usage: { input: 20, output: 8 } },
      // Post-compaction step.
      { text: ['done'], usage: { input: 40, output: 4 } },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: { ping: pingTool() },
      compaction: { threshold: 50, verbatimTail: 2 },
      instructions: 'byte-stable-system',
    });
    const session = await agent.createSession();
    const handle = await session.run('first user');
    const events = await collect(handle.events);
    const result = await handle.result;

    expect(result.outcome).toBe('completed');
    expect(result.text).toBe('done');

    const types = events.map((e) => e.type);
    expect(types).toContain('compaction-started');
    expect(types).toContain('compaction-finished');
    const started = types.indexOf('compaction-started');
    const finished = types.indexOf('compaction-finished');
    const step0 = types.indexOf('step-finished');
    const step1 = types.lastIndexOf('step-finished');
    expect(started).toBeGreaterThan(step0);
    expect(finished).toBeGreaterThan(started);
    expect(step1).toBeGreaterThan(finished);

    const startedEvent = events.find((e) => e.type === 'compaction-started');
    const finishedEvent = events.find((e) => e.type === 'compaction-finished');
    expect(startedEvent).toMatchObject({
      type: 'compaction-started',
      tokensBefore: 100,
    });
    expect(finishedEvent).toMatchObject({
      type: 'compaction-finished',
      tokensBefore: 100,
    });
    expect(finishedEvent).toHaveProperty('tokensAfter');

    const transcript = await session.transcript();
    const marker = transcript.find((r) => r.kind === 'compaction');
    expect(marker).toMatchObject({
      kind: 'compaction',
      summary: 'SUMMARY of early turns',
    });
    // Original messages retained — marker is append-only, not a rewrite.
    expect(transcript.some((r) => r.kind === 'message' && r.role === 'user')).toBe(
      true,
    );
    expect(
      transcript.filter((r) => r.kind === 'message').length,
    ).toBeGreaterThanOrEqual(3);

    // Next model call (index 2 — after tool step + summarize) sees derived context.
    const prompt = promptOf(model, 2);
    expect(prompt[0]).toMatchObject({
      role: 'system',
      content: 'byte-stable-system',
    });
    expect(textOf(prompt[1])).toBe('SUMMARY of early turns');
    expect((prompt[1] as { role: string }).role).toBe('user');
    // Covered early user message must not appear after the summary.
    const rest = prompt.slice(2).map(textOf).join('\n');
    expect(rest).not.toContain('first user');
  });

  it('compacts post-turn after turn-finished, without delaying the final response', async () => {
    const model = scriptedModel(
      // Turn 1 — under threshold (builds history only).
      { text: ['seed'], usage: { input: 10, output: 4 } },
      // Turn 2 — over threshold; post-turn summarize; then turn 3.
      { text: ['answer'], usage: { input: 80, output: 10 } },
      { text: ['POST summary'], usage: { input: 10, output: 5 } },
      { text: ['turn3'], usage: { input: 30, output: 4 } },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      compaction: { threshold: 50, verbatimTail: 1 },
      instructions: 'sys',
    });
    const session = await agent.createSession();
    await session.complete('seed-1');

    const handle = await session.run('seed-2');
    const events = await collect(handle.events);
    await handle.result;

    const types = events.map((e) => e.type);
    const finishedAt = types.indexOf('turn-finished');
    const compactStarted = types.indexOf('compaction-started');
    expect(finishedAt).toBeGreaterThanOrEqual(0);
    expect(compactStarted).toBeGreaterThan(finishedAt);

    // Following turn sees compacted context (summary as first user message).
    await session.complete('follow-up');
    const lastCall = model.doStreamCalls.length - 1;
    const prompt = promptOf(model, lastCall);
    expect(prompt[0]).toMatchObject({ role: 'system', content: 'sys' });
    expect((prompt[1] as { role: string }).role).toBe('user');
    expect(textOf(prompt[1])).toBe('POST summary');
  });

  it('does not overflow-compact the next turn when the tokensAfter estimate stays ≥ threshold', async () => {
    // chars/4 of this summary stays over threshold; that estimate is for the
    // marker (UI), not the session watermark — otherwise turn 3 would compact
    // again before the first provider report.
    const longSummary = 'SUMMARY '.repeat(80);
    const model = scriptedModel(
      { text: ['seed'], usage: { input: 10, output: 4 } },
      { text: ['answer'], usage: { input: 80, output: 10 } },
      { text: [longSummary], usage: { input: 10, output: 5 } },
      { text: ['turn3'], usage: { input: 30, output: 4 } },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      compaction: { threshold: 50, verbatimTail: 1 },
      instructions: 'sys',
    });
    const session = await agent.createSession();
    await session.complete('seed-1');
    await session.complete('seed-2');

    const marker = (await session.transcript()).find(
      (r) => r.kind === 'compaction',
    );
    expect(marker).toMatchObject({ kind: 'compaction' });
    if (marker?.kind !== 'compaction') throw new Error('expected marker');
    expect(marker.tokensAfter).toBeGreaterThanOrEqual(50);

    const callsAfterCompact = model.doStreamCalls.length;
    await session.complete('follow-up');
    expect(model.doStreamCalls).toHaveLength(callsAfterCompact + 1);
    expect(textOf(promptOf(model, model.doStreamCalls.length - 1)[1])).toBe(
      longSummary.trim(),
    );
  });

  it('uses the configured compaction model for summarization', async () => {
    const main = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'ping', input: {} }],
        usage: { input: 100, output: 5 },
      },
      { text: ['after'], usage: { input: 40, output: 4 } },
    );
    const cheap = scriptedModel({
      text: ['cheap-summary'],
      usage: { input: 5, output: 3 },
    });

    const agent = createAgent({
      models: { main, cheap },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: { ping: pingTool() },
      compaction: { threshold: 50, verbatimTail: 2, model: 'cheap' },
    });
    const session = await agent.createSession();
    await session.complete('go');

    expect(cheap.doStreamCalls.length).toBeGreaterThanOrEqual(1);
    // Main's second call (post-compact) should see the cheap model's summary.
    const prompt = promptOf(main, 1);
    const userMsgs = prompt.filter(
      (m) => (m as { role: string }).role === 'user',
    );
    expect(userMsgs.some((m) => textOf(m) === 'cheap-summary')).toBe(true);
  });

  it('fails the turn with SessionStoreError when marker persist cannot patch the watermark', async () => {
    const inner = memorySessionStore();
    let failWatermarkPatch = false;
    const store: SessionStore = {
      createMeta: (meta) => inner.createMeta(meta),
      getMeta: (id) => inner.getMeta(id),
      read: (id) => inner.read(id),
      copyPrefix: (from, to, through) => inner.copyPrefix(from, to, through),
      touch: (id) => inner.touch(id),
      async append(id, records) {
        await inner.append(id, records);
        if (records.some((r) => r.kind === 'compaction')) {
          failWatermarkPatch = true;
        }
      },
      async patchMeta(id, patch) {
        if (failWatermarkPatch) {
          throw new Error('meta write failed');
        }
        await inner.patchMeta(id, patch);
      },
    };

    const model = scriptedModel({
      text: ['answer'],
      usage: { input: 80, output: 10 },
    });
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store,
      compaction: { threshold: 50, verbatimTail: 1 },
      maxRetries: 0,
    });
    const session = await agent.createSession();
    const handle = await session.run('go');

    await expect(handle.result).rejects.toBeInstanceOf(SessionStoreError);
    const events = await collect(handle.events);
    expect(
      events.some((e) => e.type === 'error' && e.code === 'compaction-failure'),
    ).toBe(false);
    expect(events.some((e) => e.type === 'error' && e.code === 'session-store')).toBe(
      true,
    );
  });

  it('does not overflow-compact again after a marker landed but the watermark patch failed', async () => {
    const inner = memorySessionStore();
    let failNextWatermarkPatch = false;
    const store: SessionStore = {
      createMeta: (meta) => inner.createMeta(meta),
      getMeta: (id) => inner.getMeta(id),
      read: (id) => inner.read(id),
      copyPrefix: (from, to, through) => inner.copyPrefix(from, to, through),
      touch: (id) => inner.touch(id),
      async append(id, records) {
        await inner.append(id, records);
        if (records.some((r) => r.kind === 'compaction')) {
          failNextWatermarkPatch = true;
        }
      },
      async patchMeta(id, patch) {
        if (failNextWatermarkPatch) {
          failNextWatermarkPatch = false;
          throw new Error('meta write failed');
        }
        await inner.patchMeta(id, patch);
      },
    };

    const model = scriptedModel(
      { text: ['answer'], usage: { input: 80, output: 10 } },
      { text: ['SUMMARY'], usage: { input: 10, output: 5 } },
      { text: ['next'], usage: { input: 20, output: 4 } },
      { text: ['should-not-summarize'], usage: { input: 5, output: 3 } },
    );
    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store,
      compaction: { threshold: 50, verbatimTail: 1 },
      maxRetries: 0,
    });
    const session = await agent.createSession();
    const handle = await session.run('go');
    await expect(handle.result).rejects.toBeInstanceOf(SessionStoreError);

    expect(
      (await session.transcript()).filter((r) => r.kind === 'compaction'),
    ).toHaveLength(1);

    await session.complete('follow-up');
    expect(
      (await session.transcript()).filter((r) => r.kind === 'compaction'),
    ).toHaveLength(1);
    expect(model.doStreamCalls).toHaveLength(3);
  });

  it('soft-fails summarization: warning event, turn continues, retries next checkpoint', async () => {
    const model = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'ping', input: {} }],
        usage: { input: 100, output: 5 },
      },
      // First summarization attempt fails.
      { reject: { message: 'summarizer down', isRetryable: false } },
      // Step 2 still runs (soft fail).
      {
        toolCalls: [{ toolCallId: 'c2', toolName: 'ping', input: {} }],
        usage: { input: 110, output: 5 },
      },
      // Retry summarization at next checkpoint succeeds.
      { text: ['recovered-summary'], usage: { input: 10, output: 4 } },
      { text: ['final'], usage: { input: 40, output: 4 } },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: { ping: pingTool() },
      compaction: { threshold: 50, verbatimTail: 2 },
      // Disable provider retries so the reject surfaces immediately.
      maxRetries: 0,
    });
    const session = await agent.createSession();
    const handle = await session.run('go');
    const events = await collect(handle.events);
    const result = await handle.result;

    expect(result.outcome).toBe('completed');
    expect(result.text).toBe('final');

    const soft = events.find(
      (e) => e.type === 'error' && e.code === 'compaction-failure',
    );
    expect(soft).toBeDefined();
    // Turn was not failed by the soft error — turn-finished still present.
    expect(events.some((e) => e.type === 'turn-finished')).toBe(true);

    const transcript = await session.transcript();
    const markers = transcript.filter((r) => r.kind === 'compaction');
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ summary: 'recovered-summary' });
  });

  it('soft-fails when the compaction model fails while the session model stays healthy', async () => {
    const main = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'ping', input: {} }],
        usage: { input: 100, output: 5 },
      },
      // Post-soft-fail step — session model must still answer.
      { text: ['session-still-ok'], usage: { input: 40, output: 4 } },
    );
    const cheap = scriptedModel({
      reject: { message: 'cheap model down', isRetryable: false },
    });

    const agent = createAgent({
      models: { main, cheap },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: { ping: pingTool() },
      compaction: { threshold: 50, verbatimTail: 2, model: 'cheap' },
      maxRetries: 0,
    });
    const session = await agent.createSession();
    const handle = await session.run('go');
    const events = await collect(handle.events);
    const result = await handle.result;

    expect(result.outcome).toBe('completed');
    expect(result.text).toBe('session-still-ok');
    expect(cheap.doStreamCalls.length).toBeGreaterThanOrEqual(1);
    expect(main.doStreamCalls).toHaveLength(2);

    expect(
      events.find(
        (e) => e.type === 'error' && e.code === 'compaction-failure',
      ),
    ).toMatchObject({ message: 'cheap model down' });
    expect(events.some((e) => e.type === 'turn-finished')).toBe(true);
    expect(
      (await session.transcript()).some((r) => r.kind === 'compaction'),
    ).toBe(false);
  });

  it('verbatim tail never splits a tool-call / tool-result pair', async () => {
    const model = scriptedModel(
      {
        toolCalls: [{ toolCallId: 'c1', toolName: 'ping', input: {} }],
        usage: { input: 100, output: 5 },
      },
      { text: ['pair-safe-summary'], usage: { input: 10, output: 4 } },
      { text: ['ok'], usage: { input: 40, output: 4 } },
    );

    const agent = createAgent({
      models: { main: model },
      defaultModel: 'main',
      store: memorySessionStore(),
      tools: { ping: pingTool() },
      // Tail of 1 would naively cut between assistant(tool-call) and tool result —
      // governor must keep the pair together.
      compaction: { threshold: 50, verbatimTail: 1 },
      instructions: 'sys',
    });
    const session = await agent.createSession();
    await session.complete('go');

    const prompt = promptOf(model, 2);
    const roles = prompt.map((m) => (m as { role: string }).role);
    // Derived context after summary must include a matched tool pair, not a bare result.
    const toolIdx = roles.indexOf('tool');
    if (toolIdx !== -1) {
      expect(roles[toolIdx - 1]).toBe('assistant');
    }
    const transcript = await session.transcript();
    const marker = transcript.find((r) => r.kind === 'compaction');
    expect(marker).toBeDefined();
    // coversThrough must be before the tool-call assistant (pair kept in tail).
    const ids = transcript.map((r) => r.id);
    const assistantTool = transcript.find(
      (r) =>
        r.kind === 'message' &&
        r.role === 'assistant' &&
        r.parts.some((p) => p.type === 'tool-call'),
    );
    expect(assistantTool).toBeDefined();
    if (marker !== undefined && assistantTool !== undefined) {
      expect(ids.indexOf(marker.coversThrough)).toBeLessThan(
        ids.indexOf(assistantTool.id),
      );
    }
  });
});
