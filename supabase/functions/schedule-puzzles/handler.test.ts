import { describe, expect, it } from 'vitest';
import { planSchedule } from '../_shared/scheduler/index.ts';
import { DEFAULT_SCHEDULER_CONFIG, type PlanInput, type PlanOutput, type ScheduledPuzzle } from '../_shared/scheduler/types.ts';
import { type ScheduleDeps, type SchedulerInputs, handleSchedulePuzzles, mergeConfig } from './handler.ts';

const NOW = Date.parse('2027-02-01T12:00:00Z'); // live window ends 2027-02-02 -> fromDate 2027-02-03

function bank(): Pick<SchedulerInputs, 'pairs' | 'categories' | 'axisIds'> {
  const categories = Array.from({ length: 80 }, (_, i) => ({ id: `cat-${i}`, tags: [`t${i}`], active: true }));
  const axisIds = ['alphabetical', 'longer', 'newer'];
  const pairs = categories.flatMap((c, i) =>
    axisIds.map((axisId, j) => ({ categoryId: c.id, axisId, playable: true, difficulty: 0.5, band: (['easy', 'medium', 'hard'] as const)[(i + j) % 3]! })),
  );
  return { categories, pairs, axisIds };
}

function makeDeps(over: Partial<ScheduleDeps> = {}, inputs: Partial<SchedulerInputs> = {}) {
  const applied: { upserts: ScheduledPuzzle[]; warnings: PlanOutput['warnings'] }[] = [];
  const deps: ScheduleDeps = {
    now: () => NOW,
    schedulerSecret: 's3cret',
    getUser: async (t) => (t === 'admin' || t === 'user' ? { id: t, email: null, isAnonymous: false } : null),
    isAdmin: async (id) => id === 'admin',
    loadInputs: async () => ({
      launchDate: '2027-01-01',
      config: null,
      existing: [],
      pinned: [],
      vetoes: [],
      ...bank(),
      ...inputs,
    }),
    apply: async (upserts, warnings) => {
      applied.push({ upserts, warnings });
      return upserts.length;
    },
    plan: planSchedule,
    nonce: () => 'n',
    ...over,
  };
  return { deps, applied };
}

const req = (secret: string | null, token: string | null = null, method = 'POST') => ({ method, secret, token });

describe('schedule-puzzles: auth', () => {
  it('accepts the secret header or an admin token, nothing else', async () => {
    const { deps } = makeDeps();
    expect((await handleSchedulePuzzles(req('s3cret'), deps)).status).toBe(200);
    expect((await handleSchedulePuzzles(req(null, 'admin'), deps)).status).toBe(200);
    expect((await handleSchedulePuzzles(req('wrong'), deps)).status).toBe(401);
    expect((await handleSchedulePuzzles(req(null), deps)).status).toBe(401);
    expect((await handleSchedulePuzzles(req(null, 'user'), deps)).status).toBe(403);
    expect((await handleSchedulePuzzles(req(null, 'expired'), deps)).status).toBe(401);
    expect((await handleSchedulePuzzles(req('s3cret', null, 'GET'), deps)).status).toBe(405);
  });

  it('an unset SCHEDULER_SECRET never authenticates', async () => {
    const { deps } = makeDeps({ schedulerSecret: '' });
    expect((await handleSchedulePuzzles(req(''), deps)).status).toBe(401);
  });
});

describe('schedule-puzzles: planning', () => {
  it('plans from the first date after the live window, for horizonDays', async () => {
    const { deps, applied } = makeDeps();
    const res = await handleSchedulePuzzles(req('s3cret'), deps);
    expect(res.body).toMatchObject({ ok: true, trigger: 'cron', fromDate: '2027-02-03', horizonDays: 30, inserted: 30 });
    const dates = applied[0]!.upserts.map((u) => u.date);
    expect(dates[0]).toBe('2027-02-03');
    expect(dates.every((d) => d >= '2027-02-03')).toBe(true);
    expect(applied[0]!.upserts[0]!.number).toBe(34);
  });

  it('uses the stored config merged over the defaults', async () => {
    const { deps, applied } = makeDeps({}, { config: { horizonDays: 5 } });
    await handleSchedulePuzzles(req('s3cret'), deps);
    expect(applied[0]!.upserts).toHaveLength(5);
  });

  it('retries with another seed when a vetoed pair comes back', async () => {
    const seeds: string[] = [];
    const vetoed = { date: '2027-02-03', categoryId: 'cat-1', axisId: 'longer' };
    const plan = (input: PlanInput): PlanOutput => {
      seeds.push(input.seed);
      const pick = seeds.length === 1 ? vetoed : { ...vetoed, categoryId: 'cat-2' };
      return { upserts: [{ ...pick, number: 34, band: 'easy', source: 'scheduler' }], warnings: [] };
    };
    const { deps, applied } = makeDeps({ plan }, { vetoes: [vetoed] });
    await handleSchedulePuzzles(req('s3cret'), deps);
    expect(seeds).toEqual(['2027-02-03:n:0', '2027-02-03:n:1']);
    expect(applied[0]!.upserts[0]!.categoryId).toBe('cat-2');
  });

  it('drops a pick that stays vetoed and records a warning', async () => {
    const vetoed = { date: '2027-02-03', categoryId: 'cat-1', axisId: 'longer' };
    const plan = (): PlanOutput => ({ upserts: [{ ...vetoed, number: 34, band: 'easy', source: 'scheduler' }], warnings: [] });
    const { deps, applied } = makeDeps({ plan }, { vetoes: [vetoed] });
    const res = await handleSchedulePuzzles(req('s3cret'), deps);
    expect(applied[0]!.upserts).toEqual([]);
    expect(applied[0]!.warnings).toEqual([{ date: '2027-02-03', reason: expect.stringMatching(/vetoed/) }]);
    expect(res.body).toMatchObject({ inserted: 0 });
  });
});

describe('mergeConfig', () => {
  it('fills missing keys and rejects invalid values', () => {
    expect(mergeConfig(null)).toEqual(DEFAULT_SCHEDULER_CONFIG);
    const m = mergeConfig({ horizonDays: -3, weekdayBands: ['easy'] as never, playable: { minMaxChainCommon: 10 } as never });
    expect(m.horizonDays).toBe(30);
    expect(m.weekdayBands).toEqual(DEFAULT_SCHEDULER_CONFIG.weekdayBands);
    expect(m.playable).toEqual({ ...DEFAULT_SCHEDULER_CONFIG.playable, minMaxChainCommon: 10 });
  });
});
