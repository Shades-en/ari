import { randomUUID } from 'node:crypto';

import type {
  MessagePart,
  TranscriptMessage,
  UserMessageInput,
} from '../types.js';

type AssistantPart = Extract<
  MessagePart,
  { type: 'text' | 'reasoning' | 'tool-call' }
>;
type ToolResultPart = Extract<MessagePart, { type: 'tool-result' }>;

export function toUserRecord(
  message: UserMessageInput,
  turnId: string,
): TranscriptMessage {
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
): TranscriptMessage {
  const parts: AssistantPart[] = [];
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
  };
}

export function toToolRecord(
  turnId: string,
  parts: ToolResultPart[],
): TranscriptMessage {
  return {
    kind: 'message',
    id: randomUUID(),
    turnId,
    at: new Date().toISOString(),
    role: 'tool',
    parts,
  };
}
