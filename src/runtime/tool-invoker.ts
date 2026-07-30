import { describeError } from '../errors.js';
import { asJsonValue } from '../utils.js';

import type { ToolContext } from '../tools/define-tool.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { MessagePart } from '../types.js';

export interface ToolCallRequest {
  toolCallId: string;
  toolName: string;
  input: unknown;
}

export interface ToolInvocation {
  toolCallId: string;
  toolName: string;
  output: unknown;
  isError: boolean;
}

/**
 * Sequential tool execution for one step (waves ticket adds scheduling).
 * Throws from `execute` become `isError` results — never fail the turn (D16.1).
 */
export class ToolInvoker {
  constructor(private readonly registry: ToolRegistry) {}

  async invokeAll(
    calls: ToolCallRequest[],
    ctx: ToolContext,
  ): Promise<ToolInvocation[]> {
    const results: ToolInvocation[] = [];
    for (const call of calls) {
      results.push(await this.invokeOne(call, ctx));
    }
    return results;
  }

  private async invokeOne(
    call: ToolCallRequest,
    ctx: ToolContext,
  ): Promise<ToolInvocation> {
    const tool = this.registry.get(call.toolName);
    if (tool === undefined) {
      return {
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        output: `Unknown tool: ${call.toolName}`,
        isError: true,
      };
    }
    try {
      const raw = await tool.execute(call.input, ctx);
      const json = asJsonValue(raw);
      if (!json.ok) {
        return {
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          output: json.message,
          isError: true,
        };
      }
      return {
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        output: json.value,
        isError: false,
      };
    } catch (error) {
      return {
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        output: describeError(error),
        isError: true,
      };
    }
  }
}

export function toToolResultParts(
  results: ToolInvocation[],
): Extract<MessagePart, { type: 'tool-result' }>[] {
  return results.map((result) => ({
    type: 'tool-result' as const,
    toolCallId: result.toolCallId,
    toolName: result.toolName,
    output: result.output,
    isError: result.isError,
  }));
}
