# Contributing to LoRA Studio API

Thank you for your interest in contributing to the **LoRA Studio API**!

## Prerequisites

- **Node.js** `26` (see `.node-version`)
- **pnpm** `12` (`corepack enable`)

## Getting Started

1. Fork and clone the repository.
2. Install dependencies and Git hooks (`lefthook` is installed automatically via `prepare`):

   ```bash
   pnpm install
   ```

3. Apply local D1 migrations:

   ```bash
   pnpm db:migrate:local
   ```

4. Optional: copy `.dev.vars.example` to `.dev.vars` to test `X-Maintainer-Token` verification locally.
5. Start the local Worker dev server:

   ```bash
   pnpm dev
   ```

## Code Style & Quality Checks

This repository uses `vite-plus` (OXC `oxlint` with type-aware rules, `oxfmt`, and `vitest` inside workerd/Miniflare), enforced by `lefthook` and CI:

```bash
pnpm check
```

Individual commands:

- `pnpm types` — regenerate `.cloudflare/types/index.d.ts`
- `pnpm lint` / `pnpm lint:fix` — run `vp lint`
- `pnpm fmt` / `pnpm fmt:check` — run `vp fmt`
- `pnpm typecheck` — typecheck via `vp check --no-fmt --no-lint`
- `pnpm test` — run Vitest tests inside Miniflare
- `pnpm build` — build the Worker with `cf build`

## Commit Messages

Commits are validated by `commitlint` using [Conventional Commits](https://www.conventionalcommits.org/):

- `feat: ...` — new features
- `fix: ...` — bug fixes
- `docs: ...` — documentation updates
- `refactor: ...` — code refactoring without behavior changes
- `perf: ...` — performance improvements
- `test: ...` — adding or updating tests
- `chore: ...` / `ci: ...` / `build: ...` — maintenance and tooling

## Pull Requests

1. Create a focused branch from `main`.
2. Ensure `pnpm check` and `pnpm build` pass locally.
3. Open a pull request with a clear description of the change.
