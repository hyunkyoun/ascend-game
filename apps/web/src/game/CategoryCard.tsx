import type { ChainEntry, Puzzle } from '@ascend/engine';
import { getAxis } from '@ascend/engine';
import { firstAnswerHint } from './format.ts';

interface Props {
  puzzle: Puzzle;
  last: ChainEntry | undefined;
  /** Bumps on every accepted answer, to replay the "landed" animation. */
  acceptSeq: number;
}

/** The category, the rule, and the answer to beat. Has its own backdrop so it reads over any sky. */
export function CategoryCard({ puzzle, last, acceptSeq }: Props) {
  const instruction = getAxis(puzzle.axisId).instruction(puzzle.category);
  return (
    <section className="card category-card" data-testid="category-card" aria-label="Category">
      <h2 className="category-card__name">{puzzle.category.name}.</h2>
      <p className="category-card__rule">{instruction}</p>
      <div className="category-card__cut" aria-hidden="true" />
      <div className="beat" data-testid="last-answer">
        {last ? (
          <>
            <span className="beat__label">
              Beat<span className="sr-only">:</span>{' '}
            </span>
            <span key={acceptSeq} className={`beat__word${last.tight ? ' is-tight' : ''}`} data-testid="last-answer-form">
              {last.form}
            </span>
          </>
        ) : (
          <span className="beat__hint">{firstAnswerHint(puzzle.category.name)}</span>
        )}
      </div>
    </section>
  );
}
