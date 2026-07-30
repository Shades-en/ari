/**
 * JSON-compatible values safe to hand to the provider as `type: 'json'`.
 * Matches AI SDK `JSONValue` structurally without importing it here.
 */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

/**
 * Fail-closed JSON gate for tool outputs (not a real serializer).
 * Round-trips through JSON; rejects circular / BigInt / undefined / function /
 * symbol. When a proper tool-result serializer lands, replace this
 * implementation — keep the invariant: non-encodable output → `isError` /
 * `error-text`, never an opaque provider failure.
 */
export function asJsonValue(
  value: unknown,
): { ok: true; value: JsonValue } | { ok: false; message: string } {
  if (
    value === undefined ||
    typeof value === 'function' ||
    typeof value === 'symbol'
  ) {
    return {
      ok: false,
      message: 'Tool output is not JSON-serializable',
    };
  }
  try {
    return { ok: true, value: JSON.parse(JSON.stringify(value)) as JsonValue };
  } catch (error) {
    const detail =
      error instanceof Error && error.message !== ''
        ? error.message
        : 'unknown error';
    return {
      ok: false,
      message: `Tool output is not JSON-serializable: ${detail}`,
    };
  }
}
