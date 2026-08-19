/**
 * Terminal chrome for interactive examples. Not an ari API — colors,
 * transcript preview, and a numbered print. Each example still owns
 * printEvent / render (those teach that verb's events).
 */
import type { TranscriptRecord } from 'ari';

export const DIM = '\x1b[2m';
export const CYAN = '\x1b[36m';
export const YELLOW = '\x1b[33m';
export const RESET = '\x1b[0m';

export function previewRecord(record: TranscriptRecord): string {
  if (record.kind === 'compaction') {
    return `${CYAN}⋯ compacted (${String(record.tokensBefore)}→${String(record.tokensAfter)}) ⋯${RESET}`;
  }
  if (record.role === 'user') {
    return `${CYAN}[user]${RESET} ${record.parts.map((p) => p.text).join('')}`;
  }
  if (record.role === 'tool') {
    const body = record.parts
      .map((p) => `${p.toolName}=${JSON.stringify(p.output)}`)
      .join(' ');
    return `${DIM}[tool] ${body}${RESET}`;
  }
  const body = record.parts
    .map((p) =>
      p.type === 'text'
        ? p.text
        : p.type === 'tool-call'
          ? `${YELLOW}[call ${p.toolName}]${RESET}`
          : `${DIM}[reasoning]${RESET}`,
    )
    .join(' ');
  const halted =
    record.interrupted === true ? ` ${DIM}(interrupted)${RESET}` : '';
  return `${YELLOW}[assistant]${RESET} ${body}${halted}`;
}

export function printTranscript(
  records: TranscriptRecord[],
  sessionId?: string,
): void {
  const where = sessionId === undefined ? '' : ` · ${sessionId}`;
  console.log(
    `${DIM}── transcript (${String(records.length)})${where} ──${RESET}`,
  );
  records.forEach((record, i) => {
    console.log(`  ${String(i + 1).padStart(2)}  ${previewRecord(record)}`);
  });
  console.log(`${DIM}────────────────${RESET}`);
}
