import { randomUUID } from 'node:crypto';

import type {
  AssistantMessage,
  AssistantMessagePart,
  ToolMessage,
  ToolResultPart,
  UserMessage,
  UserMessageInput,
} from '../types/index.js';

export function toUserRecord(
  message: UserMessageInput,
  turnId: string,
): UserMessage {
  return {
    kind: 'message',
    id: randomUUID(),
    turnId,
    at: new Date().toISOString(),
    role: 'user',
    parts: [{ type: 'text', text: message }],
  };
}

export function toAssistantRecord(
  turnId: string,
  outcome: {
    text: string;
    reasoning: string;
    toolCalls: {
      toolCallId: string;
      toolName: string;
      input: unknown;
    }[];
  },
  opts: { interrupted?: true } = {},
): AssistantMessage {
  const parts: AssistantMessagePart[] = [];
  if (outcome.reasoning !== '') {
    parts.push({ type: 'reasoning', text: outcome.reasoning });
  }
  if (outcome.text !== '') {
    parts.push({ type: 'text', text: outcome.text });
  }
  for (const call of outcome.toolCalls) {
    parts.push({
      type: 'tool-call',
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      input: call.input,
    });
  }
  return {
    kind: 'message',
    id: randomUUID(),
    turnId,
    at: new Date().toISOString(),
    role: 'assistant',
    parts,
    ...(opts.interrupted === true ? { interrupted: true as const } : {}),
  };
}

export function toToolRecord(
  turnId: string,
  parts: ToolResultPart[],
): ToolMessage {
  return {
    kind: 'message',
    id: randomUUID(),
    turnId,
    at: new Date().toISOString(),
    role: 'tool',
    parts,
  };
}
