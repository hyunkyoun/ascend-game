import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type FormEvent } from 'react';

export interface AnswerInputHandle {
  focus(): void;
}

interface Props {
  disabled: boolean;
  onSubmit(value: string): void;
  /** Bumps on every rejection to replay the shake (or colour flash with reduced motion). */
  rejectSeq: number;
  rejectMessage: string | null;
  categoryName: string;
}

/**
 * The answer field. Stays focused for the whole run: it never blurs on submit, and it takes
 * focus back if the player taps empty space (but not if they tab to another control).
 */
export const AnswerInput = forwardRef<AnswerInputHandle, Props>(function AnswerInput(
  { disabled, onSubmit, rejectSeq, rejectMessage, categoryName },
  ref,
) {
  const inputRef = useRef<HTMLInputElement>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  const [value, setValue] = useState('');

  // Restart the reject animation in place (re-mounting would drop focus and the keyboard).
  useEffect(() => {
    const el = fieldRef.current;
    if (!el || rejectSeq === 0) return;
    el.classList.remove('is-rejected');
    void el.offsetWidth;
    el.classList.add('is-rejected');
  }, [rejectSeq]);
  useImperativeHandle(ref, () => ({ focus: () => inputRef.current?.focus({ preventScroll: true }) }), []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (disabled) return;
    const v = value;
    if (v.trim() === '') return;
    setValue('');
    onSubmit(v);
    inputRef.current?.focus({ preventScroll: true });
  };

  return (
    <form className="answer" onSubmit={submit} autoComplete="off" noValidate>
      <div ref={fieldRef} className="answer__field">
        <label htmlFor="answer-input" className="sr-only">
          Your answer: name one of the {categoryName.toLowerCase()}
        </label>
        <input
          ref={inputRef}
          id="answer-input"
          className="answer__input"
          data-testid="answer-input"
          type="text"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onBlur={(e) => {
            if (disabled || e.relatedTarget) return;
            requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
          }}
          placeholder="Type an answer"
          enterKeyHint="go"
          autoCapitalize="words"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          maxLength={100}
          disabled={disabled}
          aria-describedby={rejectMessage ? 'answer-reject' : undefined}
          aria-invalid={rejectMessage ? true : undefined}
        />
        <button
          type="submit"
          className="answer__go"
          disabled={disabled}
          // Keep the keyboard up: don't let the button steal focus from the input.
          onPointerDown={(e) => e.preventDefault()}
          // Out of the tab order on purpose: Enter in the field submits the same form, and Tab
          // from the field should reach the page's other controls rather than stop here (the
          // field re-takes focus only on blurs to nothing, see onBlur above). Pointer and
          // screen-reader users still reach it: it is a labelled, visible submit button.
          tabIndex={-1}
          aria-label="Submit answer"
        >
          Go
        </button>
      </div>
      <p id="answer-reject" className="answer__reject" data-testid="reject-message" aria-hidden={rejectMessage ? undefined : true}>
        {rejectMessage ?? ''}
      </p>
    </form>
  );
});
