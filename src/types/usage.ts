/** Token usage in ari's own vocabulary, mapped from model-reported usage (D17). */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

/** Side-effect class for wave scheduling (D9). */
export type ToolEffect = 'read' | 'write' | 'destructive';
