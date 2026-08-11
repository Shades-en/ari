import type { CompactionConfig, ModelParams, SessionConfig } from '../types/index.js';

/** Shallow session-config merge; `modelParams` / `compaction` layer deeper. */
export function mergeSessionConfig(
  base?: SessionConfig,
  overlay?: SessionConfig,
): SessionConfig {
  if (base === undefined && overlay === undefined) return {};
  const modelParams = mergeModelParams(base?.modelParams, overlay?.modelParams);
  const compaction = mergeCompaction(base?.compaction, overlay?.compaction);
  return {
    ...base,
    ...overlay,
    ...modelParams,
    ...compaction,
  };
}

function mergeCompaction(
  base?: CompactionConfig,
  overlay?: CompactionConfig,
): { compaction?: CompactionConfig } {
  if (base === undefined && overlay === undefined) return {};
  return { compaction: { ...base, ...overlay } };
}

function mergeModelParams(
  ...layers: (ModelParams | undefined)[]
): { modelParams?: ModelParams } {
  let merged: ModelParams | undefined;
  for (const layer of layers) {
    if (layer === undefined) continue;
    const providerOptions = mergeProviderOptions(
      merged?.providerOptions,
      layer.providerOptions,
    );
    const next: ModelParams = { ...merged, ...layer };
    if (providerOptions !== undefined) next.providerOptions = providerOptions;
    else delete next.providerOptions;
    merged = next;
  }
  return merged !== undefined ? { modelParams: merged } : {};
}

/** Per-provider shallow merge so layered providerOptions bags accumulate. */
function mergeProviderOptions(
  base?: Record<string, Record<string, unknown>>,
  overlay?: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> | undefined {
  if (base === undefined && overlay === undefined) return undefined;
  const keys = new Set([
    ...Object.keys(base ?? {}),
    ...Object.keys(overlay ?? {}),
  ]);
  const out: Record<string, Record<string, unknown>> = {};
  for (const key of keys) {
    out[key] = { ...base?.[key], ...overlay?.[key] };
  }
  return out;
}
