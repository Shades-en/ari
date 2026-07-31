import { ToolInvoker, toToolResultParts } from './tool-invoker.js';
import { toAssistantRecord, toToolRecord } from './transcript-records.js';
import { WaveScheduler, WaveValidator } from './wave-scheduler.js';

import type { EventChannel } from './event-channel.js';
import type { ToolInvocation } from './tool-invoker.js';
import type { TranscriptWriter } from './transcript-writer.js';
import type { StepToolCall } from '../provider/gateway.js';
import type { ToolContext } from '../tools/define-tool.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { TokenUsage, TranscriptRecord } from '../types.js';

/**
 * Execute tool waves for one step. Returns true when halt aborted a wave
 * before the step could finish (D3 / D9).
 */
export class ToolPhase {
  private readonly invoker: ToolInvoker;
  private readonly scheduler = new WaveScheduler();
  private readonly validator = new WaveValidator();

  constructor(private readonly tools: ToolRegistry) {
    this.invoker = new ToolInvoker(tools);
  }

  async run(
    turnId: string,
    channel: EventChannel,
    writer: TranscriptWriter,
    context: TranscriptRecord[],
    outcome: {
      text: string;
      reasoning: string;
      usage: TokenUsage;
      toolCalls: StepToolCall[];
    },
    toolCtx: ToolContext,
  ): Promise<boolean> {
    const waves = this.scheduler.schedule(
      outcome.toolCalls,
      (name) => this.tools.get(name)?.effect ?? 'write',
    );
    this.validator.assertValid(outcome.toolCalls, waves);

    const results: ToolInvocation[] = [];
    for (const wave of waves) {
      if (toolCtx.abortSignal.aborted) {
        await writer.appendInterrupted(turnId, context, outcome);
        return true;
      }

      channel.emit({
        type: 'tool-wave-started',
        turnId,
        calls: wave.calls.map((call) => ({
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          effect: call.effect,
        })),
      });

      // invokeWave never rejects (tool errors → isError); race rejects only on halt.
      let waveResults: ToolInvocation[];
      try {
        waveResults = await Promise.race([
          this.invoker.invokeWave(wave.calls, toolCtx),
          whenAborted(toolCtx.abortSignal),
        ]);
      } catch {
        await writer.appendInterrupted(turnId, context, outcome);
        return true;
      }

      results.push(...waveResults);
      for (const result of waveResults) {
        channel.emit({
          type: 'tool-result',
          turnId,
          toolCallId: result.toolCallId,
          toolName: result.toolName,
          output: result.output,
          isError: result.isError,
        });
      }
    }

    const assistant = toAssistantRecord(turnId, outcome);
    const toolRecord = toToolRecord(turnId, toToolResultParts(results));
    context.push(assistant, toolRecord);
    await writer.appendStep([assistant, toolRecord], outcome.usage);
    return false;
  }
}

function whenAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const abort = () => {
      reject(new Error('aborted', { cause: signal.reason }));
    };
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}
