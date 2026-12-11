# Scene performance (step 10)

Measured 2026-12-11 on `agent/scene-perf` (main at 1b46599 plus the changes below).

## Setup

- Production build in fixture mode (`VITE_DATA_SOURCE=fixture`, `VITE_LAUNCH_DATE` set to the day
  of the run so puzzle #1, Alphabetical · Animals, is live), served by `vite preview`.
- Headless Chromium (Playwright), 390x844, DPR 2, mobile + touch, CPU throttling via CDP.
- Machine load: a steady 24–31% total CPU from other desktop apps (screen recorder, chat client).
  It did not drop below that during the session, so all numbers below were taken at that level.
  Treat isolated single-frame misses as noise; repeat runs are listed where they disagree.

### Methods

- **Climb**, real game route `/`: Start, then the 34 correct animals in alphabetical order, one
  every 600 ms. The fixture category has 34 items, so the real game tops out at altitude 34.
  `/scene-demo`: 40 demo events (every 5th a tight combo), 600 ms apart, from altitude 0.
  Frame times come from a rAF loop; long tasks come from a `longtask` PerformanceObserver.
- **First-event long task**: long tasks within 500 ms of the first accepted answer.
- **Idle style recalcs**: `UpdateLayoutTree` events per second on the renderer main thread,
  from a DevTools trace, with no input. `/scene-demo` uses 8 s windows; the game route uses 6 s.

## Results

### Climb, 4x and 6x CPU throttle

| Route | Throttle | Median | p95 | p99 | Frames > 33.4 ms | Long tasks > 50 ms | First-event long task |
|---|---|---|---|---|---|---|---|
| `/` | 4x | 16.7 | 16.7–16.8 | 16.8–33.4 | 0, 0, 1, 2 · one run 8 | 0, 0, 0, 0 · one run 2 (max 128 ms) | none |
| `/` | 6x | 16.7 | 16.8 | 33.3–33.4 | 7, 10 | 1, 2 (max 54 ms) | 54 ms, 53 ms |
| `/scene-demo` | 4x | 16.7 | 16.7 | 16.8 | 0 | 0 | none |
| `/scene-demo` | 6x | 16.7 | 16.7 | 16.8 | 6 | 1 (132 ms) | none |
| `/` reduced motion | 4x | 16.7 | 16.8 | 16.8 | 1 (50 ms) | 0 | none |

All times are in ms. For `/` at 4x there were five runs after the changes: four clean or near-clean, one outlier.
Three of the clean runs were traced: none had a main-thread task over 40 ms, and each missed frame
was a single dropped vsync with no main-thread work behind it. The outlier's long tasks didn't
reproduce, so they are put down to the background load. The single `/scene-demo` 6x long task
(132 ms) is likewise one-off. At 6x, the slow frames land 90–300 ms
after a submit, when the game UI's React commit and the sprite reaction coincide. None of the
frames are over 84 ms.

### Idle style recalcs per second (no throttle)

| Altitude (`/scene-demo`) | 0 | 4 | 10 | 17 | 21 | 24 | 31 | 45 |
|---|---|---|---|---|---|---|---|---|
| Recalcs/s | 6.6 | 6.4 | 4.8 | 2.3 | 3.1 | 2.4 | 3.3 | 1.4 |

Paints were 0/s at every altitude.

| Game route `/` | Scene animations on | Scene animations off |
|---|---|---|
| Pre-run screen | 5.0/s | 0/s |
| Running, altitude 10, no input | 60/s (one per frame) | 1/s |

While a run is live, the game's rAF clock and timer make Chrome produce a main-thread frame on
every vsync. On each of those frames Chrome services every running CSS animation, compositor
ones included, so there is one style pass per frame. The pass only touches animated
elements. Its cost:

| Running, 4x throttle | Alt 3 | Alt 10 | Alt 21 | Alt 30 |
|---|---|---|---|---|
| Animated elements in the pass, before | – | 36 | 21 | 33 |
| Animated elements in the pass, after | 29 | 18 | 12 | 24 |
| Avg pass, before | – | 0.96 ms | 0.60 ms | 1.08 ms |
| Avg pass, after | 0.80 ms | 0.66 ms | 0.45 ms | 0.70 ms |
| Main thread busy, after | 13.9% | 12.8% | 9.6% | 11.8% |

For comparison, with scene animations off the main thread is about 4% busy at 4x. At 1x the pass
is about 0.18 ms.

## Changes in this step (scene/ only)

- **Clouds drift in groups.** Each parallax layer has two drift wrappers (alternate clouds,
  opposite directions) instead of one animation per cloud: 21 animated elements down to 6 at
  cloud altitudes. The seeded cloud layout is unchanged.
- **Twinkles in three groups.** Three opacity-only animations, out of phase, replace one
  per star (12 down to 3).
- **Hidden aurora is paused.** When its opacity gate is 0, its sway animations get
  `animation-play-state: paused`. Paused animations cost nothing per frame.
- **Meteor mounts with a 0.1h margin** instead of 0.6h, so it isn't animating off-screen.
- Removed the now-unused `.as-twinkle` CSS.

## Reduced motion (`prefers-reduced-motion: reduce`)

Checked on the game route:

- The scene root gets `is-reduced`.
- No scene animations run, on the pre-run screen or mid-run. The only animations are the app's
  own two finite popup fades.
- After an answer the camera jumps in a single step: no layer transform changes on any frame
  after the first. The world fades opacity 0.35 to 1 over about 300 ms.
- Mid-run idle style recalcs: 4/s.
- The 4x climb: 1 frame at 50 ms, no long tasks.

## Also checked

- **Keyboard re-layout** (390x844 → 390x470): the DOM is unchanged, the sprite stays at 0.70 of
  the visible height, and restoring is exact.
- **SVG ids**: no duplicate or unprefixed ids at altitudes 0/12/21/31/45.
- **Page errors**: none in any run.
