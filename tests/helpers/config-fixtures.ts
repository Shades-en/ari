import { jsonSchema } from 'ai';

import { defineTool } from '../../src/index.js';

import { scriptedModel } from './mock-model.js';

/** Empty JSON-schema input for simple read tools in config tests. */
export const emptyInput = jsonSchema<Record<string, never>>({
  type: 'object',
  properties: {},
  additionalProperties: false,
});

export function promptJson(
  model: ReturnType<typeof scriptedModel>,
  call = 0,
): string {
  return JSON.stringify(model.doStreamCalls[call]?.prompt);
}

export function readTool(name: string, execute: () => unknown = () => ({})) {
  return defineTool({
    description: name,
    input: emptyInput,
    effect: 'read',
    execute,
  });
}
