# How agent frameworks define tools

> Research note (2026-07-27). `docs/research/` is the convention for research notes,
> alongside `docs/design/` (design docs) and `docs/adr/` (ADRs). All claims below are
> sourced from primary sources only: official docs and framework source code.
>
> **Question:** how do major agentic frameworks expose the public tool-definition API —
> can callers pass a bare function, or must they supply description + schema + handler —
> and how do they layer optional granularity (effects, approval, hooks)? What should ari
> (TypeScript) do?

Vocabulary note: mapped to ari's ([CONTEXT.md](../../CONTEXT.md)) where useful —
*Tool*, *Effect*, `defineTool`, `ToolContext`.

---

## Two camps

Frameworks fall into two camps, split largely by language runtime.

| Camp | Simple path | How the model gets a schema |
| --- | --- | --- |
| **A — bare function** (Python) | `tools=[my_fn]` | Framework introspects signature + docstring + type hints |
| **B — schema + execute** (TypeScript peers) | `tool({ description, schema, execute })` | Caller supplies Zod / JSON Schema / Standard Schema |

---

## 1. Google ADK (Python) — Camp A

**Simple path:** pass a plain Python function; ADK wraps it as `FunctionTool`.

From [ADK function tools](https://adk.dev/tools-custom/function-tools/):

> When you assign a function to an agent’s `tools` list, the framework automatically
> wraps it as a `FunctionTool`. … The ADK framework automatically inspects your Python
> function's signature—including its name, docstring, parameters, type hints, and
> default values—to generate a schema.

```python
def get_weather(city: str, unit: str = "Celsius") -> dict:
    """Retrieves the current weather for a city.

    Args:
        city: The name of the city.
        unit: The temperature unit, either 'Celsius' or 'Fahrenheit'.
    """
    return {"report": f"The weather in {city} is sunny."}

agent = Agent(model="gemini-2.5-flash", name="my_agent", tools=[get_weather])
```

**Granularity:** wrap with `FunctionTool(...)` for options such as
`require_confirmation=True` ([ADK docs](https://adk.dev/tools-custom/function-tools/)).

**Why it works:** CPython retains runtime signatures and docstrings.

---

## 2. Agno (Python) — Camp A + decorator ladder

**Simple path:** same as ADK — any Python function in `tools=[...]`.

From [Agno: Python functions as tools](https://docs.agno.com/tools/creating-tools/python-functions):

> Any python function can be used as a tool by an Agent.
> Agno builds a tool definition from the function name, docstring, and type hints.

**Granularity:** `@tool(...)` overlays confirmation, cache, hooks, stop-after-call,
custom name/description, etc., without changing the “function is the tool” core
([same page](https://docs.agno.com/tools/creating-tools/python-functions)).

Built-in parameters (`run_context`, `agent`, media, …) are stripped from the model
schema and injected at execute time ([tools overview](https://docs.agno.com/tools/overview)).

---

## 3. OpenAI Agents SDK — Camp A (Python) / Camp B (JS)

**Python:** `@function_tool` on a def; docstring + type hints
([Agent definitions](https://developers.openai.com/api/docs/guides/agents/define-agents)).

**TypeScript:** explicit `tool({ name?, description, parameters, execute })` with Zod
(or raw JSON Schema). From [Tools | OpenAI Agents SDK](https://openai.github.io/openai-agents-js/guides/tools/):

```typescript
const getWeather = tool({
  name: 'get_weather',
  description: 'Return the weather for a given city.',
  parameters: z.object({ city: z.string() }),
  async execute({ city }) {
    return `The weather in ${city} is sunny.`;
  },
});
```

**Granularity (JS):** `needsApproval`, timeouts, input/output guardrails, `isEnabled`
([same guide](https://openai.github.io/openai-agents-js/guides/tools/)).

---

## 4. Claude Agent SDK — Camp B (TypeScript) / decorator (Python)

Custom tools are four parts: name, description, input schema, handler — then wrapped
in an in-process MCP server
([Give Claude custom tools](https://code.claude.com/docs/en/agent-sdk/custom-tools)).

**TypeScript:** `tool(name, description, zodShape, handler)` — schema required; Zod
types the handler args.

**Python:** `@tool(name, description, input_schema)` — dict of types or full JSON Schema.

**Granularity:** MCP tool annotations (`readOnlyHint`, `destructiveHint`, …) for
parallel-safe hints; errors returned as `isError: true` so the loop continues
([same page](https://code.claude.com/docs/en/agent-sdk/custom-tools)).

---

## 5. OpenCode — Camp B

**Simple path:** `tool({ description, args: zod, execute })` in
`.opencode/tools/*.ts`; filename (or export name) becomes the tool name
([Custom tools](https://opencode.ai/docs/custom-tools/)).

```typescript
export default tool({
  description: "Query the project database",
  args: {
    query: tool.schema.string().describe("SQL query to execute"),
  },
  async execute(args) {
    return `Executed query: ${args.query}`;
  },
});
```

**Granularity:** `execute(args, context)` receives session/directory/worktree;
Zod via `tool.schema`.

---

## 6. Mastra — Camp B

**Simple path:** `createTool({ id, description, inputSchema, execute })` with
Standard Schema (Zod / Valibot / ArkType)
([createTool](https://mastra.ai/reference/tools/create-tool)).

**Granularity:** optional `outputSchema`; execute context includes `abortSignal`
([using tools](https://mastra.ai/docs/agents/using-tools)).

---

## 7. AI SDK — Camp B (ari’s provider layer)

`tool({ description, inputSchema, execute })` — schema required; ari already uses this
seam with **schema-only** tools (no SDK `execute`) so ari owns the loop
([ADR-0001](../adr/0001-ai-sdk-provider-layer.md), manual agent loop pattern).

`FlexibleSchema` accepts Zod, Valibot, ArkType, and `jsonSchema(...)`.

---

## Implications for ari

ari is **TypeScript** and already depends on AI SDK. Honest constraints:

1. **Camp A bare-function ergonomics are not portable** without runtime type
   reflection TypeScript does not provide. Inventing `{ input: string }` defaults or
   empty schemas for arg-taking functions would mislead the model.
2. **ari’s peers are Camp B:** Claude Agent SDK (TS), OpenCode, OpenAI Agents (JS),
   Mastra, AI SDK — all require description + runtime schema + execute, then add
   optional knobs.
3. Current `defineTool({ description, input, effect?, execute })` is already Camp B.
   The main consumer pain is schema *verbosity* (`jsonSchema({ type: 'object', … })`),
   not the overall shape. Zod (via `FlexibleSchema`) is the recommended everyday path;
   Zod is **not** a hard dependency of the `ari` package.
4. **Name from record key** (`createAgent({ tools: { multiply: … } })`) is already
   better than frameworks that also require a separate `name` / `id` field.
5. **Progressive disclosure:** keep one helper; optional `effect` (D9) now; approval /
   hooks land on existing seams (D11), not a second tool DSL — same ladder pattern as
   Agno’s `@tool` options, expressed as optional fields.

**Rejected for ari:** `tools: { multiply: (a, b) => a * b }` with inferred schema.

**Locked direction:** schema-first progressive API — see decision **D29** in
[class-diagram.md](../design/class-diagram.md).
