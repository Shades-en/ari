import { tool as aiTool } from 'ai';

import type { Tool } from './define-tool.js';
import type { ToolSet } from 'ai';

/**
 * Name → Tool registry held on Runtime. Narrowing by session config arrives
 * with the config ticket; until then every registered tool is active.
 */
export class ToolRegistry {
  constructor(private readonly tools: Record<string, Tool> = {}) {}

  get(name: string): Tool | undefined {
    return Object.hasOwn(this.tools, name) ? this.tools[name] : undefined;
  }

  /** AI SDK schema-only tools — no `execute`; ari runs tools itself. */
  toProviderTools(): ToolSet {
    const out: ToolSet = {};
    for (const [name, def] of Object.entries(this.tools)) {
      out[name] = aiTool({
        description: def.description,
        inputSchema: def.input,
      });
    }
    return out;
  }
}
