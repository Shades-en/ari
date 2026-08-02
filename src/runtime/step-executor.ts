import { ToolPhase } from './tool-phase.js';
import { toAssistantRecord } from './transcript-records.js';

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

export interface StepResult {
  text: string;
  reasoning: string;
  usage: TokenUsage;
  hadTools: boolean;
  /** Step ended because the turn's AbortSignal fired (D3). */
  aborted?: true;
}

/** One Step: model stream → tool waves (D9) → persist → step-finished. */
export class StepExecutor {
  private readonly toolsPhase: ToolPhase;

  constructor(
    private readonly gateway: ProviderGateway,
    private readonly tools: ToolRegistry,
  ) {
    this.toolsPhase = new ToolPhase(tools);
  }

  async run(
    turnId: string,
    channel: EventChannel,
    writer: TranscriptWriter,
    context: TranscriptRecord[],
    effectiveSessionConfig: SessionConfig,
    sessionId: string,
    /** Turn-level halt signal — model stream first; packaged into ToolContext only for tools (D3). */
    abortSignal: AbortSignal,
    stepIndex: number,
  ): Promise<StepResult> {
    // Fresh each step so later narrowing / extra tool sources stay correct (D14).
    const providerTools = this.tools.toProviderTools();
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
      abortSignal,
    );

    if (outcome.aborted === true) {
      await writer.appendInterrupted(turnId, context, outcome);
      return stepResult(outcome, false, true);
    }

    if (outcome.toolCalls.length === 0) {
      const assistant = toAssistantRecord(turnId, outcome);
      context.push(assistant);
      await writer.appendStep([assistant], outcome.usage);
      emitStepFinished(channel, turnId, stepIndex, outcome.usage);
      return stepResult(outcome, false, false);
    }

    const toolCtx: ToolContext = { sessionId, turnId, abortSignal };
    const abortedInTools = await this.toolsPhase.run(
      turnId,
      channel,
      writer,
      context,
      outcome,
      toolCtx,
    );
    if (abortedInTools) return stepResult(outcome, true, true);

    emitStepFinished(channel, turnId, stepIndex, outcome.usage);
    return stepResult(outcome, true, false);
  }
}

function stepResult(
  outcome: { text: string; reasoning: string; usage: TokenUsage },
  hadTools: boolean,
  aborted: boolean,
): StepResult {
  return {
    text: outcome.text,
    reasoning: outcome.reasoning,
    usage: outcome.usage,
    hadTools,
    ...(aborted ? { aborted: true as const } : {}),
  };
}

function emitStepFinished(
  channel: EventChannel,
  turnId: string,
  stepIndex: number,
  usage: TokenUsage,
): void {
  channel.emit({ type: 'step-finished', turnId, stepIndex, usage });
}
