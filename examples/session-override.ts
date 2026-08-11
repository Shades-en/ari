/**
 * Session config interactively (D14/D20/D26).
 *
 * Slash commands call `session.update` — same patch as `run(msg, config)`,
 * applied at the next turn start. A change typed while a turn is running
 * does not affect that turn; the next message picks it up.
 *
 *   OPENAI_API_KEY=… pnpm example examples/session-override.ts
 */
import { clearLine, createInterface, cursorTo, moveCursor } from 'node:readline';

import { createOpenAI } from '@ai-sdk/openai';
import { z } from 'zod';

import { createAgent, defineTool, memorySessionStore } from 'ari';

import type { AriEvent, SessionConfig, TranscriptRecord } from 'ari';

const DIM = '\x1b[2m';
const CYAN = '\x1b[36m';
const YELLOW = '\x1b[33m';
const RESET = '\x1b[0m';
const modelId = process.env['ARI_EXAMPLE_MODEL'] ?? 'gpt-5.4';
const fastModelId = process.env['ARI_EXAMPLE_FAST_MODEL'] ?? 'gpt-5.4-mini';
const openai = createOpenAI();
const store = memorySessionStore();
const DEFAULT_MODEL = 'main';
const DEFAULT_INSTRUCTIONS =
  'You are a helpful guide. Prefer short answers. Use tools when they help: ' +
  'timeNow for the clock, echo to bounce text (returns metadata.tier).';
/** Registered tool names — unset session `tools` means all of these. */
const ALL_TOOLS = ['timeNow', 'echo'] as const;

const agent = createAgent({
  models: { main: openai(modelId), fast: openai(fastModelId) },
  defaultModel: DEFAULT_MODEL,
  store,
  maxSteps: 10,
  // Agent default may also be (ctx) => string — reads metadata/config.
  // Session overrides via /role are plain strings (data for the store).
  instructions: (ctx) => {
    const tier =
      typeof ctx.metadata['tier'] === 'string' ? ctx.metadata['tier'] : 'basic';
    return `${DEFAULT_INSTRUCTIONS} (tier=${tier})`;
  },
  tools: {
    timeNow: defineTool({
      description: 'Current UTC time as ISO string',
      input: z.object({}),
      effect: 'read',
      execute: () => ({ now: new Date().toISOString() }),
    }),
    echo: defineTool({
      description: 'Echo text; includes session metadata.tier',
      input: z.object({ text: z.string() }),
      effect: 'read',
      execute: ({ text }, ctx) => ({
        text,
        tier: ctx.metadata['tier'] ?? 'none',
      }),
    }),
  },
});

const session = await agent.createSession({ metadata: { tier: 'basic' } });

console.log(
  `session override — session ${session.id}\n` +
    `${DIM}Type a message to run a turn. Slash commands patch session config` +
    ` (take effect on the next turn):${RESET}\n` +
    `${DIM}  /model main|fast     switch model by registry name${RESET}\n` +
    `${DIM}  /tool-add <name>     add a tool to the allowlist${RESET}\n` +
    `${DIM}  /tool-remove <name>  remove a tool from the allowlist${RESET}\n` +
    `${DIM}  /role <text>         set instructions string (overrides agent default)${RESET}\n` +
    `${DIM}  /temp <0-2>          modelParams.temperature (ignored by some reasoning models)${RESET}\n` +
    `${DIM}  /meta <key>=<value>  session metadata bag (tools can read it;` +
    ` ari never interprets it)${RESET}\n` +
    `${DIM}  /show                effective config + metadata${RESET}\n` +
    `${DIM}  /transcript          print the transcript${RESET}\n` +
    `${DIM}  exit${RESET}\n` +
    `${DIM}try: /tool-add timeNow → what time is it? → /tool-add echo →` +
    ` /tool-remove timeNow${RESET}\n`,
);

const rl = createInterface({
  input: process.stdin,
  output: process.stdout,
  prompt: 'you> ',
});

let busy = false;
let lineBuf = '';
const cols = () => process.stdout.columns || 80;
const rowsFor = (n: number) => Math.max(1, Math.ceil(n / cols()));

function above(write: () => void): void {
  clearLine(process.stdout, 0);
  cursorTo(process.stdout, 0);
  write();
  rl.prompt(true);
}

function eraseLive(): void {
  if (lineBuf.length === 0) return;
  const rows = rowsFor(lineBuf.length);
  moveCursor(process.stdout, 0, -rows);
  for (let i = 0; i < rows; i++) {
    clearLine(process.stdout, 0);
    if (i < rows - 1) moveCursor(process.stdout, 0, 1);
  }
  if (rows > 1) moveCursor(process.stdout, 0, -(rows - 1));
  cursorTo(process.stdout, 0);
}

function log(line: string): void {
  above(() => {
    lineBuf = '';
    process.stdout.write(`${line}\n`);
  });
}

function streamDelta(delta: string): void {
  above(() => {
    eraseLive();
    const parts = (lineBuf + delta).split('\n');
    lineBuf = parts.at(-1) ?? '';
    for (const done of parts.slice(0, -1)) process.stdout.write(`${done}\n`);
    if (lineBuf.length > 0) process.stdout.write(`${lineBuf}\n`);
  });
}

function preview(r: TranscriptRecord): string {
  if (r.kind === 'compaction') {
    return `${DIM}⋯ compacted (${String(r.tokensBefore)}→${String(r.tokensAfter)}) ⋯${RESET}`;
  }
  if (r.role === 'user') {
    return `${CYAN}[user]${RESET} ${r.parts.map((p) => p.text).join('')}`;
  }
  if (r.role === 'tool') {
    return `${DIM}[tool] ${r.parts.map((p) => `${p.toolName}=${JSON.stringify(p.output)}`).join(' ')}${RESET}`;
  }
  const body = r.parts
    .map((p) =>
      p.type === 'text'
        ? p.text
        : p.type === 'tool-call'
          ? `${YELLOW}[call ${p.toolName}]${RESET}`
          : `${DIM}[reasoning]${RESET}`,
    )
    .join(' ');
  return `${YELLOW}[assistant]${RESET} ${body}`;
}

async function render(events: AsyncIterable<AriEvent>): Promise<void> {
  for await (const event of events) {
    if (event.type === 'turn-started') {
      log(`${CYAN}[turn-started ${event.turnId.slice(0, 8)}]${RESET}`);
    } else if (event.type === 'text-delta') streamDelta(event.delta);
    else if (event.type === 'tool-wave-started') {
      log(`${YELLOW}[tool ${event.calls.map((c) => c.toolName).join(', ')}]${RESET}`);
    } else if (event.type === 'tool-result') {
      log(`${DIM}[${event.toolName}] ${JSON.stringify(event.output)}${RESET}`);
    } else if (event.type === 'message-steered') {
      log(`${CYAN}[message-steered]${RESET}`);
    } else if (event.type === 'turn-finished' || event.type === 'turn-halted') {
      log(`${DIM}[${event.type}]${RESET}`);
    } else if (event.type === 'error') {
      log(`${DIM}[error ${event.code}] ${event.message}${RESET}`);
    }
  }
  lineBuf = '';
}

async function patch(
  config?: SessionConfig,
  metadata?: Record<string, unknown>,
): Promise<void> {
  await session.update({
    ...(config !== undefined ? { config } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  });
  const meta = await store.getMeta(session.id);
  log(
    `${YELLOW}updated${RESET} ${DIM}${JSON.stringify({
      config: meta?.config,
      metadata: meta?.metadata,
    })}${RESET}`,
  );
}

/** Session allowlist, or `null` when unset (every registered tool is active). */
async function toolsAllowlist(): Promise<string[] | null> {
  const meta = await store.getMeta(session.id);
  return meta?.config?.tools !== undefined ? [...meta.config.tools] : null;
}

/** Config / inspection commands. Returns true when handled. */
async function configCmd(line: string): Promise<boolean> {
  if (line === '/show' || line === '/config') {
    const meta = await store.getMeta(session.id);
    const stored = meta?.config ?? {};
    // Unset session fields fall through to the same defaults passed to createAgent.
    const effective = {
      model: stored.model ?? DEFAULT_MODEL,
      tools: stored.tools ?? [...ALL_TOOLS],
      // Stored string wins; otherwise agent callback runs at turn start (not shown).
      instructions:
        stored.instructions ?? '(agent callback — depends on metadata)',
      ...(stored.modelParams !== undefined
        ? { modelParams: stored.modelParams }
        : {}),
    };
    log(`${DIM}config ${JSON.stringify(effective)}${RESET}`);
    log(`${DIM}metadata ${JSON.stringify(meta?.metadata ?? {})}${RESET}`);
    return true;
  }
  if (line === '/transcript' || line === 'transcript') {
    const records = await session.transcript();
    log(`${DIM}--- transcript (${String(records.length)}) ---${RESET}`);
    for (const r of records) log(preview(r));
    return true;
  }
  if (line.startsWith('/model ')) {
    await patch({ model: line.slice(7).trim() });
    return true;
  }
  if (line.startsWith('/tool-add ')) {
    const name = line.slice('/tool-add '.length).trim();
    if (!(ALL_TOOLS as readonly string[]).includes(name)) {
      log(`${DIM}unknown tool ${name} — try ${ALL_TOOLS.join(', ')}${RESET}`);
      return true;
    }
    const current = await toolsAllowlist();
    // Unset = all tools active; add starts a fresh allowlist with just this name.
    const tools =
      current === null
        ? [name]
        : current.includes(name)
          ? current
          : [...current, name];
    await patch({ tools });
    return true;
  }
  if (line.startsWith('/tool-remove ')) {
    const name = line.slice('/tool-remove '.length).trim();
    const current = await toolsAllowlist();
    // Unset = all tools active; remove builds allowlist as "all except name".
    const tools = (current ?? [...ALL_TOOLS]).filter((t) => t !== name);
    await patch({ tools });
    return true;
  }
  if (line.startsWith('/role ')) {
    const role = line.slice(6).trim();
    await patch({
      instructions: `You are ${role}. Prefer short answers. Use tools when they help.`,
    });
    return true;
  }
  if (line.startsWith('/temp ')) {
    const temperature = Number(line.slice(6).trim());
    if (Number.isNaN(temperature)) log(`${DIM}usage: /temp 0.7${RESET}`);
    else await patch({ modelParams: { temperature } });
    return true;
  }
  if (line.startsWith('/meta ')) {
    const body = line.slice(6).trim();
    const eq = body.indexOf('=');
    if (eq <= 0) log(`${DIM}usage: /meta tier=pro${RESET}`);
    else await patch(undefined, { [body.slice(0, eq)]: body.slice(eq + 1) });
    return true;
  }
  return false;
}

async function onLine(raw: string): Promise<void> {
  const line = raw.trim();
  if (line === 'exit') {
    rl.close();
    return;
  }
  if (line === '') {
    rl.prompt();
    return;
  }
  // Config cmds work idle or busy — busy patches apply at the next turn (D14).
  if (await configCmd(line)) {
    rl.prompt(true);
    return;
  }
  if (busy) {
    log(`${DIM}turn in progress — wait, or use a /command (applies next turn)${RESET}`);
    return;
  }
  busy = true;
  try {
    const handle = await session.run(line);
    await render(handle.events);
    await handle.result;
  } finally {
    busy = false;
    lineBuf = '';
    rl.prompt();
  }
}

rl.on('line', (line) => {
  void onLine(line);
});
rl.on('close', () => {
  void session.transcript().then((n) => {
    console.log(`\nbye — ${String(n.length)} transcript records.`);
    process.exit(0);
  });
});

rl.prompt();
