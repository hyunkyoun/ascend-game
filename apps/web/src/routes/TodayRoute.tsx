import { useEffect, useRef, useState } from 'react';
import { useLocalDay } from '../lib/hooks.ts';
import { PuzzleGate } from './PuzzleGate.tsx';

/**
 * "/": today's puzzle for the player's local date. If the day changes while the tab is open,
 * the new puzzle is picked up on the next visit to the tab, but never in the middle of a run.
 */
export function TodayRoute() {
  const today = useLocalDay();
  const [activeDay, setActiveDay] = useState(today);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(running);
  runningRef.current = running;

  useEffect(() => {
    if (today !== activeDay && !runningRef.current) setActiveDay(today);
  }, [today, activeDay, running]);

  return <PuzzleGate key={activeDay} selector={{ kind: 'today' }} onRunningChange={setRunning} />;
}
