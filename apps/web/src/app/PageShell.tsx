import type { ReactNode } from 'react';
import { AscentScene } from '../scene/index.ts';

interface Props {
  children: ReactNode;
  testId?: string;
  /** Scene altitude behind the page. */
  altitude?: number;
}

/** Non-game pages: the street-level scene behind one centred card. */
export function PageShell({ children, testId, altitude = 0 }: Props) {
  return (
    <div className="page" data-testid={testId}>
      <AscentScene altitude={altitude} status="ready" lastEvent={null} eventSeq={0} />
      <main className="page__body">
        <div className="card page__card">{children}</div>
      </main>
    </div>
  );
}
