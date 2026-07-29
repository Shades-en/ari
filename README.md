# Ari

**Agent Runtime Infrastructure** — a multi-purpose agent framework designed for performance, freedom, and flexibility.

## Setup

```bash
pnpm install
```

## Scripts

| Command | Description |
| --- | --- |
| `pnpm build` | Emit `dist/` |
| `pnpm typecheck` | Strict typecheck |
| `pnpm lint` | ESLint |
| `pnpm test` | Vitest |
| `pnpm example examples/…` | Build, then run an example (imports `ari` from `dist/`) |

## Stack

- TypeScript (`strict`, `module: NodeNext`, ESM)
- `tsx` for local runs
- Vitest for TDD
- AI SDK planned for provider code
