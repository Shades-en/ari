import { asJsonValue } from '../utils.js';

import type {
  AssistantMessage,
  ToolResultPart,
  TranscriptRecord,
  UserMessage,
} from '../types.js';
import type { JsonValue } from '../utils.js';
import type { ModelMessage } from 'ai';

/**
 * Transcript → Context projection: message records become model messages;
 * assistant reasoning is stored but not re-sent. Compaction-aware derivation
 * replaces this in the compaction ticket.
 */
export function toModelMessages(records: TranscriptRecord[]): ModelMessage[] {
  const messages: ModelMessage[] = [];
  for (const record of records) {
    if (record.role === 'user') {
      messages.push({ role: 'user', content: textContent(record) });
      continue;
    }
    if (record.role === 'assistant') {
      const content = assistantContent(record);
      if (content.length > 0) messages.push({ role: 'assistant', content });
      continue;
    }
    messages.push({
      role: 'tool',
      content: record.parts.map((part) => ({
        type: 'tool-result' as const,
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        output: toolResultOutput(part),
      })),
    });
  }
  return messages;
}

function toolResultOutput(
  part: ToolResultPart,
):
  | { type: 'error-text'; value: string }
  | { type: 'json'; value: JsonValue } {
  if (part.isError) {
    return { type: 'error-text', value: String(part.output) };
  }
  // Defense in depth for rehydrated transcripts that skipped ToolInvoker.
  const json = asJsonValue(part.output);
  if (!json.ok) {
    return { type: 'error-text', value: json.message };
  }
  return { type: 'json', value: json.value };
}

function textContent(record: UserMessage): string {
  return record.parts.map((part) => part.text).join('');
}

type AssistantContentPart =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown };

function assistantContent(record: AssistantMessage): AssistantContentPart[] {
  const content: AssistantContentPart[] = [];
  for (const part of record.parts) {
    if (part.type === 'text' && part.text !== '') {
      content.push({ type: 'text', text: part.text });
    } else if (part.type === 'tool-call' && record.interrupted !== true) {
      // Halt mid-tools persists tool-call parts without results (D3). Providers
      // require matched pairs — omit dangling calls from the next model context.
      content.push({
        type: 'tool-call',
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        input: part.input,
      });
    }
  }
  return content;
}
