import type { TokenUsage } from '../types/index.js';

export function zeroUsage(): TokenUsage {
  return { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
}

/** Just compacted — wait for the next streamStep report (D17). Below any threshold. */
export function pendingUsage(): TokenUsage {
  return { inputTokens: 1, outputTokens: 0, totalTokens: 1 };
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}
