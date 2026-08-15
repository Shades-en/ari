/**
 * Mid-turn control + text→tool→text (essay → getInfo → essay).
 *   run / queue / /s steer / /halt / /transcript / exit
 *   OPENAI_API_KEY=… pnpm example examples/steer-queue.ts
 */
import { clearLine, createInterface, cursorTo, moveCursor } from 'node:readline';

import { createOpenAI } from '@ai-sdk/openai';
import { z } from 'zod';

import { createAgent, defineTool, memorySessionStore } from 'ari';

import type { AriEvent, Session, TranscriptRecord } from 'ari';

const DIM = '\x1b[2m';
const CYAN = '\x1b[36m';
const YELLOW = '\x1b[33m';
const RESET = '\x1b[0m';
const modelId = process.env['ARI_EXAMPLE_MODEL'] ?? 'gpt-5.4';
const openai = createOpenAI();

const agent = createAgent({
  models: { main: openai(modelId) },
  defaultModel: 'main',
  store: memorySessionStore(),
  maxSteps: 10,
  instructions:
    'Helpful writer. Finish every part of the request. When you need to look ' +
    'up a topic, call getInfo (one topic per call). Text-only step ends the ' +
    'turn — if you still need getInfo after writing, include that tool call ' +
    'in the same step as the preceding text.',
  tools: {
    getInfo: defineTool({
      description: 'Look up notes for one topic before writing about it.',
      input: z.object({ topic: z.string().describe('Topic to look up') }),
      effect: 'read',
      execute({ topic }) {
        return { topic, notes: `Key facts about ${topic} for writing.` };
      },
    }),
  },
});

const session = await agent.createSession();
const byId: Session = agent.session(session.id);

console.log(
  `example: session ${session.id}, model ${modelId}\n` +
    `${DIM}mid> message=queue  /s=steer  /halt=stop  /transcript${RESET}\n` +
    `${DIM}try: "Write a 500-word essay on global warming; when done, call ` +
    `getInfo for tsunamis (same step), then write 500 words on tsunamis."\n` +
    `then try /steer to change the topic or queue more topics to write about${RESET}\n`,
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
      p.type === 'text' ? p.text : p.type === 'tool-call'
        ? `${YELLOW}[call ${p.toolName}]${RESET}` : `${DIM}[reasoning]${RESET}`,
    )
    .join(' ');
  return `${YELLOW}[assistant]${RESET} ${body}${r.interrupted === true ? ` ${DIM}(interrupted)${RESET}` : ''}`;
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

async function showTranscript(): Promise<void> {
  const records = await session.transcript();
  log(`${DIM}--- transcript (${String(records.length)}) ---${RESET}`);
  for (const r of records) log(preview(r));
}

async function onLine(raw: string): Promise<void> {
  const line = raw.trim();
  if (line === 'exit') {
    rl.close();
    return;
  }
  if (line === '/transcript' || line === 'transcript') {
    await showTranscript();
    rl.prompt(true);
    return;
  }
  if (!busy) {
    if (line === '') {
      rl.prompt();
      return;
    }
    busy = true;
    rl.setPrompt('mid> ');
    const handle = await session.run(line);
    rl.prompt();
    try {
      await render(handle.events);
      await handle.result;
    } finally {
      busy = false;
      lineBuf = '';
      rl.setPrompt('you> ');
      rl.prompt();
    }
    return;
  }
  try {
    if (line === '/halt' || line === '/stop') {
      await byId.halt();
      log(`${DIM}halted${RESET}`);
    } else if (line.startsWith('/s ') || line.startsWith('/steer ')) {
      const msg = line.replace(/^\/s(?:teer)?\s+/, '');
      await byId.steer(msg);
      log(`${YELLOW}steered${RESET} ${DIM}${msg}${RESET}`);
    } else if (line !== '') {
      await byId.queue(line);
      log(`${YELLOW}queued${RESET} ${DIM}${line}${RESET}`);
    }
  } catch (e) {
    log(`${DIM}${e instanceof Error ? e.message : String(e)}${RESET}`);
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
