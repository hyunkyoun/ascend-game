import { useParams } from 'react-router-dom';
import { useDayHold } from '../lib/hooks.ts';
import { NotFound } from './NotFoundRoute.tsx';
import { PuzzleGate } from './PuzzleGate.tsx';
import { parsePuzzleNumber } from './routeParams.ts';

/**
 * /puzzle/:number: today's number plays, a past one goes through the archive entitlement, a
 * future one is an admin preview (or not found). The decision is made in PuzzleGate from the
 * server's answer. A day change re-checks the number, but never mid-run or over fresh results.
 */
export function PuzzleNumberRoute() {
  const { number } = useParams();
  const { activeDay, setBusy } = useDayHold();
  const n = parsePuzzleNumber(number);
  if (n === null) return <NotFound />;
  return <PuzzleGate key={`${activeDay}:${n}`} selector={{ kind: 'number', number: n }} onBusyChange={setBusy} />;
}
