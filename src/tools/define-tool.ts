import type { FlexibleSchema } from 'ai';

/** Side-effect class for wave scheduling (D9). Unused until the waves ticket. */
export type ToolEffect = 'read' | 'write' | 'destructive';

/**
 * Context passed to every tool `execute` (session/turn identity + abort).
 * The abort signal is unused until the halt ticket.
 */
export interface ToolContext {
  sessionId: string;
  turnId: string;
  abortSignal: AbortSignal;
}

/**
 * A registered tool — code, not data (D14). Built via {@link defineTool};
 * sessions may later narrow the active set by name.
 */
export interface Tool<In = unknown> {
  description: string;
  input: FlexibleSchema<In>;
  effect: ToolEffect;
  execute(input: In, ctx: ToolContext): Promise<unknown>;
}

export interface DefineToolOptions<In> {
  description: string;
  /** Runtime schema for the model — Zod / Valibot / jsonSchema / … (D29). */
  input: FlexibleSchema<In>;
  /** Defaults to `write` (D9). */
  effect?: ToolEffect;
  /** Sync or async — `Promise.resolve` normalizes at the Tool boundary. */
  execute(input: In, ctx: ToolContext): unknown;
}

/**
 * Register a tool for `createAgent({ tools })` (D29). Schema-first: every tool
 * needs description + runtime input schema + execute. `effect` defaults to
 * `write`.
 */
export function defineTool<In>(def: DefineToolOptions<In>): Tool<In> {
  return {
    description: def.description,
    input: def.input,
    effect: def.effect ?? 'write',
    execute: (input, ctx) => Promise.resolve(def.execute(input, ctx)),
  };
}
