import { streamText } from 'ai';

import { AriError, describeError } from '../errors.js';
import { asJsonValue } from '../utils.js';

import type { MessagePart, TokenUsage, TranscriptRecord } from '../types.js';
import type { JsonValue } from '../utils.js';
import type { LanguageModel, ModelMessage, ToolSet } from 'ai';

/** One tool call requested by the model in a Step. */
export interface StepToolCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
}

/** What one Step's model call produced, in ari vocabulary. */
export interface StepOutcome {
  text: string;
  reasoning: string;
  usage: TokenUsage;
  toolCalls: StepToolCall[];
}

export interface StepInput {
  instructions?: string;
  records: TranscriptRecord[];
  tools?: ToolSet;
}

/**
 * The AI SDK seam (ADR-0001): the only class that talks to `streamText`.
 * One model call per invocation — ari owns the multi-step loop (manual agent
 * loop: schema-only tools, execute outside the SDK).
 *
 * Model placement (revisit in #18): today the default `LanguageModel` is
 * ctor-fixed. For per-session/turn model switching (and compaction's cheap
 * model), resolve name → instance upstream and pass `model` on {@link StepInput}
 * per call — do not keep a single baked instance on the gateway.
 */
export class ProviderGateway {
  constructor(private readonly model: LanguageModel) {}

  async streamStep(
    input: StepInput,
    emit: { text: (delta: string) => void; reasoning: (delta: string) => void },
  ): Promise<StepOutcome> {
    const result = streamText({
      model: this.model,
      messages: toModelMessages(input.records),
      ...(input.instructions !== undefined
        ? { system: input.instructions }
        : {}),
      ...(input.tools !== undefined ? { tools: input.tools } : {}),
      onError: () => {
        // handled via the stream 'error' part
      },
    });

    let text = '';
    let reasoning = '';
    let usage: TokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
    const toolCalls: StepToolCall[] = [];

    for await (const part of result.stream) {
      switch (part.type) {
        case 'text-delta':
          text += part.text;
          emit.text(part.text);
          break;
        case 'reasoning-delta':
          reasoning += part.text;
          emit.reasoning(part.text);
          break;
        case 'tool-call':
          toolCalls.push({
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            input: part.input,
          });
          break;
        case 'finish-step':
          usage = mapUsage(part.usage);
          break;
        case 'error':
          throw new AriError('provider-failure', describeError(part.error), {
            cause: part.error,
          });
        default:
          break;
      }
    }

    return { text, reasoning, usage, toolCalls };
  }
}

/**
 * Transcript → Context projection: message records become model messages;
 * assistant reasoning is stored but not re-sent. Compaction-aware derivation
 * replaces this in the compaction ticket.
 */
function toModelMessages(records: TranscriptRecord[]): ModelMessage[] {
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
      content: record.parts
        .filter((part) => part.type === 'tool-result')
        .map((part) => ({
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
  part: Extract<MessagePart, { type: 'tool-result' }>,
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

function textContent(record: TranscriptRecord): string {
  return record.parts
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('');
}

type AssistantContentPart =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown };

function assistantContent(record: TranscriptRecord): AssistantContentPart[] {
  const content: AssistantContentPart[] = [];
  for (const part of record.parts) {
    if (part.type === 'text' && part.text !== '') {
      content.push({ type: 'text', text: part.text });
    } else if (part.type === 'tool-call') {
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

function mapUsage(usage: {
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  totalTokens: number | undefined;
}): TokenUsage {
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  return {
    inputTokens,
    outputTokens,
    totalTokens: usage.totalTokens ?? inputTokens + outputTokens,
  };
}
