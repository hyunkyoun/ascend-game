import { useState, type CSSProperties } from 'react';
import type { ChainEntry, RunEvent } from '@ascend/engine';
import { AscentScene, useReducedMotionPreference } from '../scene/index.ts';

const FORMS = ['Lion', 'Otter', 'Puma', 'Quail', 'Raven', 'Sloth', 'Tapir', 'Urial', 'Viper', 'Walrus'];
const MULTS = [1, 1.5, 2, 2.5, 3];

function fakeEntry(n: number, tight: boolean, combo: number): ChainEntry {
  const form = FORMS[n % FORMS.length]!;
  const comboMultiplier = tight ? MULTS[Math.min(combo, MULTS.length) - 1]! : 0;
  const base = 100 + 10 * (n - 1);
  const tightPts = tight ? Math.round(50 * comboMultiplier) : 0;
  const speed = tight ? 25 : 0;
  return {
    itemId: `demo-${n}`,
    form,
    typed: form.toLowerCase(),
    atMs: n * 2100,
    tight,
    points: { base, tight: tightPts, comboMultiplier, speed, total: base + tightPts + speed },
  };
}

function initialAltitude(): number {
  const v = Number(new URLSearchParams(window.location.search).get('alt'));
  return Number.isFinite(v) ? Math.max(0, Math.min(200, Math.round(v))) : 0;
}

/**
 * /scene-demo — drives the AscentScene with fabricated RunEvents.
 * Query params: ?alt=24 (start altitude), ?ui=0 (hide controls), ?reduced=1, ?card=1.
 */
export function SceneDemoRoute() {
  const params = new URLSearchParams(window.location.search);
  const [altitude, setAltitude] = useState(initialAltitude);
  const [status, setStatus] = useState<'ready' | 'running' | 'ended'>(() => (initialAltitude() > 0 ? 'running' : 'ready'));
  const [lastEvent, setLastEvent] = useState<RunEvent | null>(null);
  const [eventSeq, setEventSeq] = useState(0);
  const [combo, setCombo] = useState(0);
  const systemReduced = useReducedMotionPreference();
  const [reduced, setReduced] = useState<boolean>(params.get('reduced') === '1' ? true : systemReduced);
  const [showUi, setShowUi] = useState(params.get('ui') !== '0');
  const [showCard, setShowCard] = useState(params.get('card') === '1');

  const emit = (ev: RunEvent) => {
    setLastEvent(ev);
    setEventSeq((s) => s + 1);
  };

  const accept = (tight: boolean) => {
    if (status === 'ended') return;
    const n = altitude + 1;
    const nextCombo = tight ? Math.max(2, combo + 1) : 0;
    setCombo(nextCombo);
    setAltitude(n);
    setStatus('running');
    emit({ kind: 'accepted', entry: fakeEntry(n, tight, nextCombo), comboStreak: nextCombo });
  };

  const reject = () => {
    if (status === 'ended') return;
    setStatus('running');
    emit({ kind: 'rejected', reject: 'rule', message: "Must come after 'Lion' alphabetically", typed: 'cat' });
  };

  const end = () => {
    if (status === 'ended') return;
    setStatus('ended');
    emit({ kind: 'ended' });
  };

  const reset = () => {
    setAltitude(0);
    setCombo(0);
    setStatus('ready');
    setLastEvent(null);
  };

  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'hidden', background: '#0b1026' }}>
      <AscentScene altitude={altitude} status={status} lastEvent={lastEvent} eventSeq={eventSeq} reducedMotion={reduced} />

      {showCard && (
        <div style={cardStyle}>
          <div style={{ fontSize: 13, opacity: 0.7 }}>Overlay placeholder</div>
          <div style={{ fontSize: 22, fontWeight: 700, margin: '6px 0 14px' }}>Animals</div>
          <div style={{ height: 44, borderRadius: 12, background: 'rgba(255,255,255,0.9)' }} />
        </div>
      )}

      {showUi ? (
        <div style={panelStyle} data-testid="scene-demo-controls">
          <div style={rowStyle}>
            <button style={btn} onClick={() => accept(false)}>Correct</button>
            <button style={btn} onClick={() => accept(true)}>Tight combo</button>
            <button style={btn} onClick={reject}>Wrong</button>
            <button style={btn} onClick={end}>End run</button>
            <button style={btn} onClick={reset}>Reset</button>
          </div>
          <div style={rowStyle}>
            <label style={labelStyle}>
              Altitude {altitude}
              <input
                type="range"
                min={0}
                max={60}
                value={Math.min(altitude, 60)}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setAltitude(v);
                  setStatus(v > 0 ? 'running' : 'ready');
                }}
                style={{ flex: 1, minWidth: 120 }}
              />
            </label>
            <label style={labelStyle}>
              <input type="checkbox" checked={reduced} onChange={(e) => setReduced(e.target.checked)} /> Reduced motion
            </label>
            <label style={labelStyle}>
              <input type="checkbox" checked={showCard} onChange={(e) => setShowCard(e.target.checked)} /> Card
            </label>
            <button style={{ ...btn, padding: '6px 10px' }} onClick={() => setShowUi(false)}>Hide</button>
          </div>
          <div style={{ fontSize: 12, opacity: 0.75 }}>
            {status} · combo {combo} · event #{eventSeq} {lastEvent ? `(${lastEvent.kind})` : ''}
          </div>
        </div>
      ) : (
        <button style={{ ...btn, position: 'fixed', top: 10, right: 10, opacity: 0.6 }} onClick={() => setShowUi(true)} data-testid="scene-demo-show">
          Controls
        </button>
      )}
    </div>
  );
}

const panelStyle: CSSProperties = {
  position: 'fixed',
  left: 8,
  right: 8,
  top: 8,
  margin: '0 auto',
  maxWidth: 560,
  padding: 10,
  borderRadius: 14,
  background: 'rgba(12, 14, 40, 0.72)',
  color: '#f4efe6',
  font: '14px/1.3 system-ui, sans-serif',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  zIndex: 10,
};

const rowStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' };

const labelStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 auto' };

const btn: CSSProperties = {
  font: 'inherit',
  padding: '7px 11px',
  borderRadius: 10,
  border: '1px solid rgba(255,255,255,0.25)',
  background: 'rgba(255,255,255,0.1)',
  color: 'inherit',
  cursor: 'pointer',
};

const cardStyle: CSSProperties = {
  position: 'fixed',
  left: '50%',
  top: '30%',
  transform: 'translateX(-50%)',
  width: 'min(86vw, 420px)',
  padding: 18,
  borderRadius: 18,
  background: 'rgba(20, 22, 56, 0.55)',
  color: '#fff',
  font: '15px/1.3 system-ui, sans-serif',
  zIndex: 5,
};
