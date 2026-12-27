# AGENTS.md

> [!WARNING]
> Keep changes focused and minimal. If a requested change breaks the `HardwareReportV1` payload contract with `lora-studio/lora-studio` or `lora-studio/website`, stop and confirm with the user first.

## Meta & Language

- Write all code, migrations, documentation, and commit messages in **English**. Respond to the user in **Russian** unless the user switches languages.

## Git Workflow

1. **Conventional Branches**: Use `<type>/<short-kebab-description>` (`feat`, `fix`, `chore`, `docs`, `ci`, `refactor`, `test`).
2. **Conventional Commits & PR Titles**: Format `<type>(<scope>): <concise imperative summary>`. Enforced by `lefthook` (`commitlint`) and CI.
3. **Safety**: Never force-push (`git push --force`) and never merge PRs (`gh pr merge` is forbidden).

## Tooling & Stack Invariants

- Use the existing `cf` (`cloudflare.config.ts`) and `vite-plus` (`vp lint`, `vp fmt`, `vp check`, `vp test`) toolchain. Do **not** add legacy `wrangler.jsonc` or duplicate standalone `oxlint`/`oxfmt` packages.
- Keep `fmt.useTabs: false` (2-space indentation) to match `lora-studio/lora-studio`.
- Never log, store, or accept PII (paths, prompts, trigger words, dataset names, IP addresses, tokens, hostnames).
- Keep `model_id` validated against `lora-studio/registry` (`REGISTRY_URL`) and always reject `"custom"`.
- Keep D1 queries parameterized and never concatenate raw user input into SQL.

## Verification

Run before every commit:

```bash
pnpm check
pnpm build
```

## Protected Zones (Ask Before Touching)

- `.github/workflows/*`
- `migrations/*` (existing migrations must remain immutable; add a new numbered migration instead)
- Breaking changes to `src/schema/report.ts`
- Destructive Git actions (`git push --force`, `git reset --hard`, `gh pr merge`)
