/**
 * Fork and edit — branch a session by prefix copy.
 *
 * Chat UI mapping:
 *   "start a branch"    → session.fork()                     // /fork
 *   "edit this message" → fork({ atMessageId }).run(edited)  // /edit
 *                         atMessageId = last record you keep
 *
 * Fork is a sessionId-only route (no SSE): it returns a ready Session.
 * Ari stamps forkedFrom / forkRoot on the new session's meta. Which
 * branch is active (this demo's /use) is still the consumer's concern.
 *
 *   OPENAI_API_KEY=… pnpm example examples/fork-edit.ts
 *
 * Needs OPENAI_API_KEY (e.g. via examples/.env).
 */
import { createInterface } from 'node:readline/promises';

import { createOpenAI } from '@ai-sdk/openai';

import { createAgent, memorySessionStore } from 'ari';

import {
  CYAN,
  DIM,
  printTranscript,
  RESET,
  YELLOW,
} from './repl-style.js';

import type { AriEvent, Session, SessionStore } from 'ari';
const modelId = process.env['ARI_EXAMPLE_MODEL'] ?? 'gpt-5.4-mini';
const openai = createOpenAI();
const store: SessionStore = memorySessionStore();

const agent = createAgent({
  models: { main: openai(modelId) },
  defaultModel: 'main',
  store,
  instructions: 'You are a concise assistant. Prefer short answers.',
});

let active: Session = await agent.createSession();
const sessions: Session[] = [active];

console.log(
  `example: session ${active.id}\n` +
    `${DIM}chat on the active session. Fork is sessionId-only (no SSE).${RESET}\n` +
    `${DIM}  /fork              copy full history → new session, switch to it${RESET}\n` +
    `${DIM}  /edit <n> <text>   replace user message n (fork at n-1, then run)${RESET}\n` +
    `${DIM}  /sessions          tracked sessions + forkedFrom / forkRoot${RESET}\n` +
    `${DIM}  /use <id-prefix>   switch active session${RESET}\n` +
    `${DIM}  /transcript        numbered records (n is what /edit uses)${RESET}\n` +
    `${DIM}prompt is you [session · n]> — n is this message's /edit number${RESET}\n` +
    `${DIM}try: two turns → /edit 3 <replacement> → /sessions${RESET}\n`,
);

const rl = createInterface({
  input: process.stdin,
  output: process.stdout,
  prompt: await promptFor(active),
});
rl.prompt();

for await (const line of rl) {
  const text = line.trim();
  if (text === '' || text === 'exit') {
    if (text === 'exit') break;
    rl.prompt();
    continue;
  }
  if (await command(text)) {
    rl.setPrompt(await promptFor(active));
    rl.prompt();
    continue;
  }

  const handle = await active.run(text);
  for await (const event of handle.events) printEvent(event);
  console.log();
  rl.setPrompt(await promptFor(active));
  rl.prompt();
}

rl.close();
await agent.close();

async function promptFor(session: Session): Promise<string> {
  const n = (await session.transcript()).length + 1;
  return `you [${session.id.slice(0, 8)} · ${String(n)}]> `;
}

function printEvent(event: AriEvent): void {
  if (event.type === 'text-delta') process.stdout.write(event.delta);
  else if (event.type === 'error') {
    process.stdout.write(`\n${DIM}[error ${event.code}] ${event.message}${RESET}\n`);
  }
}

function adopt(session: Session, note: string): void {
  sessions.push(session);
  active = session;
  console.log(
    `${YELLOW}${note}${RESET} ${DIM}${session.id} (original untouched)${RESET}`,
  );
}

async function command(text: string): Promise<boolean> {
  if (text === '/transcript') {
    printTranscript(await active.transcript(), active.id.slice(0, 8));
    return true;
  }
  if (text === '/sessions') {
    for (const session of sessions) {
      const mark = session.id === active.id ? `${CYAN}*${RESET}` : ' ';
      const meta = await store.getMeta(session.id);
      const from = meta?.forkedFrom ?? 'root';
      const root = meta?.forkRoot ?? session.id;
      const n = String((await session.transcript()).length);
      console.log(
        `${mark} ${session.id}  ${DIM}${n} records  from ${from}  root ${root}${RESET}`,
      );
    }
    return true;
  }
  if (text === '/fork') {
    adopt(await active.fork(), 'forked');
    return true;
  }
  if (text.startsWith('/use ')) {
    const prefix = text.slice(5).trim();
    const found = sessions.find((s) => s.id.startsWith(prefix));
    if (found === undefined) {
      console.log(`${DIM}no tracked session starts with ${prefix}${RESET}`);
    } else {
      active = found;
      console.log(`${YELLOW}active${RESET} ${DIM}${active.id}${RESET}`);
    }
    return true;
  }
  if (text.startsWith('/edit ')) {
    await edit(text.slice(6).trim());
    return true;
  }
  return false;
}

/** Consumer edit idiom: replace user message n. First message → new session. */
async function edit(body: string): Promise<void> {
  const space = body.indexOf(' ');
  const n = Number(space === -1 ? body : body.slice(0, space));
  const replacement = space === -1 ? '' : body.slice(space + 1).trim();
  if (!Number.isInteger(n) || n < 1 || replacement === '') {
    console.log(`${DIM}usage: /edit <n> <replacement text>${RESET}`);
    return;
  }
  const records = await active.transcript();
  const target = records[n - 1];
  if (target?.kind !== 'message' || target.role !== 'user') {
    console.log(`${DIM}record ${String(n)} is not a user message${RESET}`);
    return;
  }
  // Editing #1 has no prior record to keep — a new session is the fork.
  const prior = records[n - 2];
  const next =
    prior === undefined
      ? await agent.createSession()
      : await active.fork({ atMessageId: prior.id });
  adopt(next, `edit at ${String(n)}`);
  const handle = await next.run(replacement);
  for await (const event of handle.events) printEvent(event);
  console.log();
}
