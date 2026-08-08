import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

/** A tool call the mock model emits in one Step. */
export interface ScriptedToolCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
}

/** Reject `doStream` before any chunks (exercises AI SDK retries). */
export interface ScriptedReject {
  message: string;
  isRetryable?: boolean;
  statusCode?: number;
}

/** One scripted model response (one Step's worth of stream chunks). */
export interface TurnScript {
  reasoning?: string[];
  text?: string[];
  toolCalls?: ScriptedToolCall[];
  usage?: { input: number; output: number };
  /** Emit an error chunk after the deltas instead of finishing normally. */
  error?: string;
  /** Reject the model call entirely (retryable by default). */
  reject?: ScriptedReject;
  /** Delay before the first chunk (ms) — for halt-mid-stream tests. */
  initialDelayInMs?: number;
  /** Delay between chunks (ms) — for halt-mid-stream tests. */
  chunkDelayInMs?: number;
}

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamChunk =
  StreamResult['stream'] extends ReadableStream<infer PART> ? PART : never;

function buildChunks(script: TurnScript): StreamChunk[] {
  const chunks: StreamChunk[] = [];
  const reasoning = script.reasoning ?? [];
  const text = script.text ?? [];
  const toolCalls = script.toolCalls ?? [];
  const usage = script.usage ?? { input: 3, output: 10 };

  if (reasoning.length > 0) {
    chunks.push({ type: 'reasoning-start', id: 'r-1' });
    for (const delta of reasoning) {
      chunks.push({ type: 'reasoning-delta', id: 'r-1', delta });
    }
    chunks.push({ type: 'reasoning-end', id: 'r-1' });
  }

  if (text.length > 0) {
    chunks.push({ type: 'text-start', id: 't-1' });
    for (const delta of text) {
      chunks.push({ type: 'text-delta', id: 't-1', delta });
    }
    chunks.push({ type: 'text-end', id: 't-1' });
  }

  for (const call of toolCalls) {
    chunks.push({
      type: 'tool-call',
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      input: JSON.stringify(call.input),
    });
  }

  if (script.error !== undefined) {
    chunks.push({ type: 'error', error: new Error(script.error) });
    return chunks;
  }

  chunks.push({
    type: 'finish',
    finishReason: {
      unified: toolCalls.length > 0 ? 'tool-calls' : 'stop',
      raw: undefined,
    },
    usage: {
      inputTokens: {
        total: usage.input,
        noCache: usage.input,
        cacheRead: undefined,
        cacheWrite: undefined,
      },
      outputTokens: {
        total: usage.output,
        text: usage.output,
        reasoning: undefined,
      },
    },
  });
  return chunks;
}

function rejectError(reject: ScriptedReject): APICallError {
  return new APICallError({
    message: reject.message,
    url: 'https://example.invalid/mock',
    requestBodyValues: {},
    statusCode: reject.statusCode ?? 503,
    isRetryable: reject.isRetryable ?? true,
  });
}

/**
 * A scripted AI SDK mock model. Each `run` consumes the next script (the last
 * script repeats). Captured call options are on `.doStreamCalls` — tests use
 * them to assert what context the model actually received.
 */
export function scriptedModel(...scripts: TurnScript[]): MockLanguageModelV4 {
  let call = 0;
  return new MockLanguageModelV4({
    doStream: () => {
      const script = scripts[Math.min(call++, scripts.length - 1)] ?? {};
      if (script.reject !== undefined) {
        return Promise.reject(rejectError(script.reject));
      }
      return Promise.resolve({
        stream: simulateReadableStream({
          chunks: buildChunks(script),
          ...(script.initialDelayInMs !== undefined
            ? { initialDelayInMs: script.initialDelayInMs }
            : { initialDelayInMs: null }),
          ...(script.chunkDelayInMs !== undefined
            ? { chunkDelayInMs: script.chunkDelayInMs }
            : { chunkDelayInMs: null }),
        }),
      });
    },
  });
}
