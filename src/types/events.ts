import type { AriErrorCode } from '../errors.js';
import type { TokenUsage, ToolEffect } from './usage.js';

/** Typed semantic events — ari vocabulary, never raw provider chunks (D10). */
export type AriEvent =
  | { type: 'turn-started'; sessionId: string; turnId: string }
  | { type: 'reasoning-delta'; turnId: string; delta: string }
  | { type: 'text-delta'; turnId: string; delta: string }
  | {
      type: 'tool-wave-started';
      turnId: string;
      calls: {
        toolCallId: string;
        toolName: string;
        effect: ToolEffect;
      }[];
    }
  | {
      type: 'tool-result';
      turnId: string;
      toolCallId: string;
      toolName: string;
      output: unknown;
      isError: boolean;
    }
  | { type: 'message-steered'; turnId: string; messageId: string }
  | {
      type: 'compaction-started';
      turnId: string;
      tokensBefore: number;
    }
  | {
      type: 'compaction-finished';
      turnId: string;
      tokensBefore: number;
      tokensAfter: number;
    }
  | { type: 'step-finished'; turnId: string; stepIndex: number; usage: TokenUsage }
  | {
      type: 'turn-finished';
      turnId: string;
      outcome: 'completed';
      usage: TokenUsage;
      stopReason?: 'max-steps';
    }
  | { type: 'turn-halted'; turnId: string; usage: TokenUsage }
  | { type: 'error'; turnId: string; code: AriErrorCode; message: string };
