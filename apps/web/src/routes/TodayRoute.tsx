import { useDayHold } from '../lib/hooks.ts';
import { PuzzleGate } from './PuzzleGate.tsx';

/**
 * "/": today's puzzle for the player's local date. If the day changes while the tab is open,
 * the new puzzle is picked up on the next visit to the tab, but never in the middle of a run
 * or while that run's results are on screen.
 */
export function TodayRoute() {
  const { activeDay, setBusy } = useDayHold();
  return <PuzzleGate key={activeDay} selector={{ kind: 'today' }} onBusyChange={setBusy} />;
}
