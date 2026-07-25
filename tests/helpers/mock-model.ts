import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';

/** One scripted model response (one Step's worth of stream chunks). */
export interface TurnScript {
  reasoning?: string[];
  text?: string[];
  usage?: { input: number; output: number };
  /** Emit an error chunk after the deltas instead of finishing normally. */
  error?: string;
}

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamChunk =
  StreamResult['stream'] extends ReadableStream<infer PART> ? PART : never;

function buildChunks(script: TurnScript): StreamChunk[] {
  const chunks: StreamChunk[] = [];
  const reasoning = script.reasoning ?? [];
  const text = script.text ?? [];
  const usage = script.usage ?? { input: 3, output: 10 };

  if (reasoning.length > 0) {
    chunks.push({ type: 'reasoning-start', id: 'r-1' });
    for (const delta of reasoning) {
      chunks.push({ type: 'reasoning-delta', id: 'r-1', delta });
    }
    chunks.push({ type: 'reasoning-end', id: 'r-1' });
  }

  chunks.push({ type: 'text-start', id: 't-1' });
  for (const delta of text) {
    chunks.push({ type: 'text-delta', id: 't-1', delta });
  }
  chunks.push({ type: 'text-end', id: 't-1' });

  if (script.error !== undefined) {
    chunks.push({ type: 'error', error: new Error(script.error) });
    return chunks;
  }

  chunks.push({
    type: 'finish',
    finishReason: { unified: 'stop', raw: undefined },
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
      return Promise.resolve({
        stream: simulateReadableStream({ chunks: buildChunks(script) }),
      });
    },
  });
}
