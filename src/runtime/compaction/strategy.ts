import type { ProviderGateway } from '../../provider/gateway.js';
import type { TranscriptMessage } from '../../types/index.js';
import type { LanguageModel } from 'ai';

const SUMMARIZE_INSTRUCTIONS =
  'Summarize the conversation so far for continuity. Preserve decisions, ' +
  'facts, tool outcomes, and open tasks. Be concise. Reply with the summary ' +
  'only — no preamble.';

/**
 * How to summarize (D8 / D21): one model call over the covered messages.
 * Compact N≥2 is rolling — previous marker summary plus newly covered turns.
 * Default strategy — kept internal so a memory/retrieval adapter can land later.
 */
export class SummarizeCompaction {
  constructor(private readonly gateway: ProviderGateway) {}

  async summarize(
    model: LanguageModel,
    covered: TranscriptMessage[],
    abortSignal: AbortSignal,
    previousSummary?: string,
  ): Promise<string> {
    const body = formatCovered(covered, previousSummary);
    const text = await this.gateway.completeText(
      {
        model,
        instructions: SUMMARIZE_INSTRUCTIONS,
        prompt: body,
      },
      abortSignal,
    );
    const summary = text.trim();
    if (summary === '') {
      throw new Error('compaction summarization returned empty text');
    }
    return summary;
  }
}

function formatCovered(
  covered: TranscriptMessage[],
  previousSummary?: string,
): string {
  const lines: string[] = [];
  if (previousSummary !== undefined && previousSummary !== '') {
    lines.push(`Prior summary: ${previousSummary}`);
  }
  for (const msg of covered) {
    if (msg.role === 'user') {
      lines.push(`User: ${msg.parts.map((p) => p.text).join('')}`);
      continue;
    }
    if (msg.role === 'assistant') {
      const bits: string[] = [];
      for (const part of msg.parts) {
        if (part.type === 'text') bits.push(part.text);
        else if (part.type === 'tool-call') {
          bits.push(`[tool-call ${part.toolName} ${JSON.stringify(part.input)}]`);
        }
      }
      lines.push(`Assistant: ${bits.join(' ')}`);
      continue;
    }
    for (const part of msg.parts) {
      lines.push(
        `Tool ${part.toolName}${part.isError ? ' (error)' : ''}: ${JSON.stringify(part.output)}`,
      );
    }
  }
  return lines.join('\n');
}
