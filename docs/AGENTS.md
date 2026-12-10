# Rules for build and test agents

Read `docs/PLAN.md` first. It is the approved architecture.

## Frozen contracts (do not edit; ask the lead in your final report if a change is needed)
- `packages/engine/src/types.ts`
- `packages/engine/src/index.ts` (public API surface). Adding new exports is allowed for the engine agent only.
- Function signatures and documented semantics in the engine stub files (`axes/*.ts`, `validate/*.ts`, `scoring/*.ts`, `run/runEngine.ts`, `share.ts`). Implementations may change, signatures may not.
- `packages/engine/src/scoring/config.ts` constants
- `packages/scheduler/src/types.ts`
- `supabase/migrations/20261210000001_core.sql`. Add new migrations with later timestamps instead. Never edit an existing migration.
- `tests/fixtures/puzzles.ts` (you may add new fixture files next to it)

## Ownership (only touch your own area, plus new files clearly inside it)
| Agent | Owns |
|---|---|
| Engine | `packages/engine/**` (implementation + `*.test.ts` beside it), `docs/ADDING_AN_AXIS.md` |
| Data | `data/**`, `scripts/upload-bank.ts`, `scripts/score-pairs.ts` |
| Scene | `apps/web/src/scene/**`, `apps/web/src/routes/SceneDemoRoute.tsx`, scene assets in `apps/web/public/scene/**` |
| Backend | `supabase/**` (except the frozen core migration), `packages/scheduler/**`, `scripts/sync-shared.ts`, `docs/PAYMENTS.md` |
| App/UI | `apps/web/src/**` except `scene/` |
| Admin | `apps/web/src/features/admin/**`, `apps/web/src/routes/AdminRoute.tsx` |
| Unit test | `tests/spec/**` |
| Playthrough | `tests/e2e/**` |
| Security | `tests/security/**` |

Root config files (`package.json`, `vitest.config.ts`, `playwright.config.ts`, `tsconfig.base.json`) belong to the lead. If you need a dependency, add it with `npm install -w <workspace>` (or `-D` at the root for test tooling) and say so in your report.

## Conventions
- TypeScript strict. Relative imports inside packages use explicit `.ts` extensions, so code runs unchanged in Deno.
- Engine and scheduler code: no DOM, Node or Deno APIs, no dependencies. Time always comes in as a parameter.
- Before you finish: `npm run typecheck` and `npx vitest run` must pass in your worktree.
- Commit your work on your branch with clear messages, ending with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Do not push. Do not merge into main.
- Final report: branch name, what you built, how you tested it, anything incomplete or uncertain, and any contract change you need.
- Never put the user's personal details (name, email) in requests to external services. Use a generic User-Agent.
