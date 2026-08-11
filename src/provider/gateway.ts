import { streamText } from 'ai';

import { toProviderError } from '../errors.js';

import { deriveModelMessages } from './context-deriver.js';

import type {
  ModelParams,
  TokenUsage,
  TranscriptRecord,
} from '../types/index.js';
import type { LanguageModel, ToolSet } from 'ai';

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
  /** True when the turn abort signal ended the stream mid-token (D3). */
  aborted?: true;
}

export interface StepInput {
  model: LanguageModel;
  instructions?: string;
  records: TranscriptRecord[];
  tools?: ToolSet;
  modelParams?: ModelParams;
}

/**
 * The AI SDK seam (ADR-0001): one `streamText` call per Step. Ari owns the
 * multi-step loop; retries are AI SDK's (`maxRetries`, default 2).
 */
export class ProviderGateway {
  constructor(private readonly maxRetries?: number) {}

  async streamStep(
    input: StepInput,
    emit: { text: (delta: string) => void; reasoning: (delta: string) => void },
    abortSignal: AbortSignal,
  ): Promise<StepOutcome> {
    const result = streamText({
      model: input.model,
      messages: deriveModelMessages(input.records),
      abortSignal,
      ...(this.maxRetries !== undefined ? { maxRetries: this.maxRetries } : {}),
      ...(input.instructions !== undefined
        ? { system: input.instructions }
        : {}),
      ...(input.tools !== undefined ? { tools: input.tools } : {}),
      ...spreadModelParams(input.modelParams),
      onError: () => {
        // handled via the stream 'error' part
      },
    });

    let text = '';
    let reasoning = '';
    let usage: TokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
    const toolCalls: StepToolCall[] = [];
    let aborted = false;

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
        case 'abort':
          aborted = true;
          break;
        case 'error':
          throw toProviderError(part.error);
        default:
          break;
      }
    }

    return {
      text,
      reasoning,
      usage,
      toolCalls,
      ...(aborted || abortSignal.aborted ? { aborted: true as const } : {}),
    };
  }

  /**
   * Collect a full text completion (used for compaction summarization). Still
   * streams internally (D10) — callers only see the assembled string.
   */
  async completeText(
    input: {
      model: LanguageModel;
      instructions?: string;
      prompt: string;
    },
    abortSignal: AbortSignal,
  ): Promise<string> {
    const result = streamText({
      model: input.model,
      messages: [{ role: 'user', content: input.prompt }],
      abortSignal,
      ...(this.maxRetries !== undefined ? { maxRetries: this.maxRetries } : {}),
      ...(input.instructions !== undefined
        ? { system: input.instructions }
        : {}),
      onError: () => {
        // handled via the stream 'error' part
      },
    });

    let text = '';
    for await (const part of result.stream) {
      if (part.type === 'text-delta') text += part.text;
      else if (part.type === 'error') throw toProviderError(part.error);
    }
    return text;
  }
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

/** Forward known CallSettings fields; leave providerOptions opaque. */
function spreadModelParams(
  params: ModelParams | undefined,
): Record<string, unknown> {
  if (params === undefined) return {};
  const {
    temperature,
    maxOutputTokens,
    topP,
    topK,
    presencePenalty,
    frequencyPenalty,
    stopSequences,
    seed,
    headers,
    providerOptions,
  } = params;
  return {
    ...(temperature !== undefined ? { temperature } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    ...(topP !== undefined ? { topP } : {}),
    ...(topK !== undefined ? { topK } : {}),
    ...(presencePenalty !== undefined ? { presencePenalty } : {}),
    ...(frequencyPenalty !== undefined ? { frequencyPenalty } : {}),
    ...(stopSequences !== undefined ? { stopSequences } : {}),
    ...(seed !== undefined ? { seed } : {}),
    ...(headers !== undefined ? { headers } : {}),
    ...(providerOptions !== undefined ? { providerOptions } : {}),
  };
}
