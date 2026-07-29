import { ToolInvoker, toToolResultParts } from './tool-invoker.js';
import { toAssistantRecord, toToolRecord } from './transcript-records.js';

import type { EventChannel } from './event-channel.js';
import type { TranscriptWriter } from './transcript-writer.js';
import type { ProviderGateway } from '../provider/gateway.js';
import type { ToolContext } from '../tools/define-tool.js';
import type { ToolRegistry } from '../tools/registry.js';
import type {
  SessionConfig,
  TokenUsage,
  TranscriptRecord,
} from '../types.js';
import type { ToolSet } from 'ai';

export interface StepResult {
  text: string;
  reasoning: string;
  usage: TokenUsage;
  hadTools: boolean;
}

/** One Step: model stream → sequential tools → persist → step-finished. */
export class StepExecutor {
  private readonly invoker: ToolInvoker;

  constructor(
    private readonly gateway: ProviderGateway,
    tools: ToolRegistry,
  ) {
    this.invoker = new ToolInvoker(tools);
  }

  async run(
    turnId: string,
    channel: EventChannel,
    writer: TranscriptWriter,
    context: TranscriptRecord[],
    effectiveSessionConfig: SessionConfig,
    providerTools: ToolSet,
    toolCtx: ToolContext,
    stepIndex: number,
  ): Promise<StepResult> {
    const outcome = await this.gateway.streamStep(
      {
        records: context,
        ...(effectiveSessionConfig.instructions !== undefined
          ? { instructions: effectiveSessionConfig.instructions }
          : {}),
        ...(Object.keys(providerTools).length > 0
          ? { tools: providerTools }
          : {}),
      },
      {
        text: (delta) => {
          channel.emit({ type: 'text-delta', turnId, delta });
        },
        reasoning: (delta) => {
          channel.emit({ type: 'reasoning-delta', turnId, delta });
        },
      },
    );

    const assistantRecord = toAssistantRecord(turnId, outcome);
    const stepRecords: TranscriptRecord[] = [assistantRecord];
    context.push(assistantRecord);

    if (outcome.toolCalls.length > 0) {
      const results = await this.invoker.invokeAll(outcome.toolCalls, toolCtx);
      for (const result of results) {
        channel.emit({
          type: 'tool-result',
          turnId,
          toolCallId: result.toolCallId,
          toolName: result.toolName,
          output: result.output,
          isError: result.isError,
        });
      }
      const toolRecord = toToolRecord(turnId, toToolResultParts(results));
      stepRecords.push(toolRecord);
      context.push(toolRecord);
    }

    await writer.appendStep(stepRecords, outcome.usage);
    channel.emit({
      type: 'step-finished',
      turnId,
      stepIndex,
      usage: outcome.usage,
    });

    return {
      text: outcome.text,
      reasoning: outcome.reasoning,
      usage: outcome.usage,
      hadTools: outcome.toolCalls.length > 0,
    };
  }
}
