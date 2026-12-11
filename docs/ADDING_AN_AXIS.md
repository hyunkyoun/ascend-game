# Adding an axis

An axis is the rule that links one answer to the next ("later in the alphabet", "more letters",
"newer"). Axes live in `packages/engine/src/axes/`. The scheduler, UI, scoring and run engine
only talk to the `Axis` interface in `packages/engine/src/types.ts`, so a new axis needs no
changes anywhere else.

## Steps

1. **Write `packages/engine/src/axes/<id>.ts`** exporting an object that implements `Axis`.
   - Evaluate rules on `answer.form` (the name or alias the player meant, correctly spelled and
     singular), never on `answer.typed`. Use `normalize()` / `letterCount()` from
     `validate/normalize.ts` for anything text-based.
   - `isValidNext` is never called for the first answer. `isTightStep` is only called when
     `isValidNext` returned true.
   - If the axis needs an item field (`year`, `height_m`, ...), list it in `requiredFields`.
     The scheduler only pairs the axis with categories whose `available_fields` include it.
     The run engine leaves items without a valid value out of the puzzle (see `hasField` in
     `axes/fields.ts`; add a type check there for a new field if it needs one), and
     `isValidNext` should still return false for them.
   - `instruction(category)` may adapt its wording to `category.tags` (Newer says "born later"
     for `people` and "taken office later" for `office-holders`). `rejectReason(prev, next)` gets
     no category, so keep it generic.
   - Keep it pure: no DOM, Node or Deno APIs, no dependencies, relative imports ending in `.ts`.
   - If the rule is "a number/string derived from the form or item must strictly increase",
     reuse `axes/chain.ts`: describe each item's values with a `ScalarAxisModel` and get
     `maxChainLength` and `difficultyStats` for free. Otherwise implement them yourself
     (`maxChain`, `maxChainCommon`, `commonCount`, `tightDensity` are required; extra numeric
     stats are allowed).
2. **Register it**: add one import and one `registerAxis(...)` line (and the re-export) to
   `packages/engine/src/axes/index.ts`. Ids must be unique; they are stored in the database.
3. **Test it**: add `packages/engine/src/axes/<id>.test.ts` covering `instruction`,
   `isValidNext` (including equal values and missing fields), `isTightStep` (boundaries),
   `rejectReason`, `maxChainLength` and `difficultyStats`. Then run
   `npm run typecheck` and `npx vitest run --project engine`.
4. **Score pairs**: `npm run score-pairs` syncs the `axes` table from the registry and computes
   `difficultyStats` for every category the axis fits, marking playable pairs.
5. **Deploy the Edge Functions** so the server re-validates runs with the new axis:
   `npm run sync-shared` (copies the engine into `supabase/functions/_shared/`), then
   `supabase functions deploy`. Deploy the web app as usual.

That's it: the scheduler starts preferring the new axis (least-used axis wins), and the UI shows
its `name` and `instruction` automatically.

## Example: "Shorter"

```ts
// packages/engine/src/axes/shorter.ts
import type { Answer, Axis, Item } from '../types.ts';
import { letterCount, normalize } from '../validate/normalize.ts';
import { longestChain, scalarDifficultyStats, type ScalarAxisModel } from './chain.ts';

// "Fewer letters" is "more negative letters", so the strictly-increasing helpers still apply.
const model: ScalarAxisModel<number> = {
  options: (item: Item) =>
    [item.name, ...item.aliases]
      .filter((form) => normalize(form) !== '')
      .map((form) => ({ form, value: -letterCount(form) })),
  isTight: (a, b) => b - a === 1, // exactly one letter shorter
};

export const shorter: Axis = {
  id: 'shorter',
  name: 'Shorter',
  requiredFields: [],
  instruction: () => 'Each answer must have fewer letters than your last.',
  isValidNext: (prev: Answer, next: Answer) => letterCount(next.form) < letterCount(prev.form),
  isTightStep: (prev: Answer, next: Answer) => letterCount(prev.form) - letterCount(next.form) === 1,
  rejectReason: (prev: Answer) => `Must be shorter than '${prev.form}' (${letterCount(prev.form)} letters)`,
  maxChainLength: (items: Item[]) => longestChain(items, model).length,
  difficultyStats: (items: Item[]) => scalarDifficultyStats(items, model),
};
```

```ts
// packages/engine/src/axes/index.ts
import { shorter } from './shorter.ts';
registerAxis(shorter);
export { alphabetical, longer, newer, shorter };
```
