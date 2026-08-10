import { tool as aiTool } from 'ai';

import { ConfigError } from '../errors.js';

import type { Tool } from './define-tool.js';
import type { ToolSet } from 'ai';

/**
 * Name → Tool registry held on Runtime. Sessions narrow the active set by
 * name list (D14); unknown names are {@link ConfigError}.
 */
export class ToolRegistry {
  constructor(private readonly tools: Record<string, Tool> = {}) {}

  get(name: string): Tool | undefined {
    return Object.hasOwn(this.tools, name) ? this.tools[name] : undefined;
  }

  /**
   * AI SDK schema-only tools — no `execute`; ari runs tools itself.
   * When `names` is set, only those tools are exposed to the model.
   */
  toProviderTools(names?: string[]): ToolSet {
    if (names === undefined) {
      return this.toToolSet(Object.entries(this.tools));
    }
    const selected: [string, Tool][] = [];
    for (const name of names) {
      const def = this.get(name);
      if (def === undefined) {
        throw new ConfigError(`tool not registered: ${name}`);
      }
      selected.push([name, def]);
    }
    return this.toToolSet(selected);
  }

  private toToolSet(entries: [string, Tool][]): ToolSet {
    const out: ToolSet = {};
    for (const [name, def] of entries) {
      out[name] = aiTool({
        description: def.description,
        inputSchema: def.input,
      });
    }
    return out;
  }
}
