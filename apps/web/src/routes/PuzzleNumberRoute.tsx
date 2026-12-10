import { useParams } from 'react-router-dom';
import { useServices } from '../app/services.tsx';
import { useLocalDay } from '../lib/hooks.ts';
import { ArchiveComingSoon } from './ArchiveComingSoon.tsx';
import { NotFound } from './NotFoundRoute.tsx';
import { PuzzleGate } from './PuzzleGate.tsx';
import { resolvePuzzleRoute } from './routeParams.ts';

/** /puzzle/:number: today's number plays, a past one is the (coming) archive, the rest is not found. */
export function PuzzleNumberRoute() {
  const { number } = useParams();
  const { data } = useServices();
  useLocalDay(); // re-render when the day changes on return to the tab
  const route = resolvePuzzleRoute(number, data.puzzles.calendar.todayNumber());
  if (route.kind === 'not-found') return <NotFound />;
  if (route.kind === 'archive') return <ArchiveComingSoon number={route.number} />;
  return <PuzzleGate selector={{ kind: 'number', number: Number(number) }} />;
}
