import { useEffect, useRef, useState } from 'react';
import type { RunEvent } from '@ascend/engine';
import { popupsForEvent, type PopupSpec } from './format.ts';

interface Live extends PopupSpec {
  id: number;
  /** Stagger index within its event. */
  order: number;
}

const LIFETIME_MS = 1200;
const STAGGER_MS = 140;

interface Props {
  event: RunEvent | null;
  eventSeq: number;
  /** Which popups this layer shows. */
  filter: (p: PopupSpec) => boolean;
  className: string;
}

/** Floating "+120", "TIGHT +50", "COMBO ×2", "FAST +25", "+5s", "−1s" callouts. Decorative (aria-hidden). */
export function Popups({ event, eventSeq, filter, className }: Props) {
  const [items, setItems] = useState<Live[]>([]);
  const nextId = useRef(1);
  const seen = useRef(eventSeq);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const filterRef = useRef(filter);
  filterRef.current = filter;

  useEffect(() => {
    if (eventSeq === seen.current) return;
    seen.current = eventSeq;
    const specs = popupsForEvent(event).filter(filterRef.current);
    if (specs.length === 0) {
      setItems([]);
      return;
    }
    const fresh = specs.map((s, order) => ({ ...s, order, id: nextId.current++ }));
    // A new event replaces the previous one's callouts, so fast typing never piles them up.
    setItems(fresh);
    const ids = new Set(fresh.map((f) => f.id));
    const t = setTimeout(() => {
      timers.current.delete(t);
      setItems((cur) => cur.filter((c) => !ids.has(c.id)));
    }, LIFETIME_MS + STAGGER_MS * specs.length);
    timers.current.add(t);
  }, [event, eventSeq]);

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);

  return (
    <div className={`popups ${className}`} aria-hidden="true">
      {items.map((p) => (
        <span
          key={p.id}
          className={`popup popup--${p.tone}`}
          data-testid="popup"
          style={{ animationDelay: `${p.order * STAGGER_MS}ms`, ['--slot' as string]: p.order }}
        >
          {p.text}
        </span>
      ))}
    </div>
  );
}
