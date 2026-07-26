import { streamText } from 'ai';

import { AriError } from '../errors.js';

import type { TokenUsage, TranscriptRecord } from '../types.js';
import type { LanguageModel, ModelMessage } from 'ai';

/** What one Step's model call produced, in ari vocabulary. */
export interface StepOutcome {
  text: string;
  reasoning: string;
  usage: TokenUsage;
}

export interface StepInput {
  instructions?: string;
  records: TranscriptRecord[];
}

/**
 * The AI SDK seam (ADR-0001): the only class that talks to `streamText`.
 * Maps provider stream parts to ari deltas via the injected `emit` callbacks,
 * reads model-reported usage (never a bundled tokenizer, D17), and converts
 * provider stream errors into typed AriErrors.
 *
 * The loop always streams (D10): a "complete response" caller is a
 * consumption choice on the handle, never a `generateText` execution mode.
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
      // Provider errors are surfaced via the stream's `error` part below and
      // converted to AriError. This replaces the SDK's default handler (which
      // logs to the console) so failures aren't double-reported.
      onError: () => {
        // handled via the stream 'error' part
      },
    });

    let text = '';
    let reasoning = '';
    let usage: TokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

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

    return { text, reasoning, usage };
  }
}

/**
 * Transcript → Context projection, skeleton form: message records become model
 * messages; assistant reasoning is stored in the Transcript but not re-sent.
 * (Compaction-aware derivation replaces this in the compaction ticket.)
 */
function toModelMessages(records: TranscriptRecord[]): ModelMessage[] {
  return records.map((record) => {
    const content = record.parts
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('');
    return record.role === 'user'
      ? { role: 'user' as const, content }
      : { role: 'assistant' as const, content };
  });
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

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
