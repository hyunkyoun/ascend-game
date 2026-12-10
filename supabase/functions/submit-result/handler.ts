/**
 * submit-result core (pure: all I/O and the clock are injected). See docs/API.md.
 *
 * The server never trusts the client's score: it replays the submitted attempts with the engine
 * against the answer list it loads itself, and stores the replayed chain/score/altitude/combo.
 */
import type { Attempt, Puzzle, PuzzleMode, RunState } from '../_shared/engine/types.ts';
import { type AuthUser, type HandlerResponse, UUID_RE, dateToMs, fail, isRecord, liveWindow, ok } from '../_shared/core.ts';
import { InvalidAttemptsError, validateAttempts } from '../_shared/engine/index.ts';

export const LIMITS = {
  /** Request bodies larger than this are rejected before parsing. */
  maxBodyBytes: 256 * 1024,
  /** Passed to the engine's validateAttempts (stricter than its ATTEMPT_LIMITS default of 2000). */
  maxAttempts: 400,
  maxInputLength: 100,
  maxAtMs: 3_600_000,
  /** Slack for client/server clock differences and network latency. */
  timingSlackMs: 5_000,
  /** Oldest accepted run start (claims of a guest run played earlier in the live window). */
  maxRunAgeMs: 36 * 60 * 60_000,
} as const;

export interface StoredResult {
  id: string;
  user_id: string;
  puzzle_id: string;
  mode: PuzzleMode;
  score: number;
  altitude: number;
  best_combo: number;
  chain: unknown;
  started_at: string;
  ended_at: string;
  created_at: string;
}

export interface NewResultRow {
  user_id: string;
  puzzle_id: string;
  mode: PuzzleMode;
  score: number;
  altitude: number;
  best_combo: number;
  chain: unknown;
  attempts: Attempt[];
  started_at: string;
  ended_at: string;
  /** answer_lists.version the server replayed against. */
  list_version: number;
  /** answer_lists.version the client says it played with (null if not sent). */
  client_list_version: number | null;
}

export interface ProfileStats {
  streak: number;
  max_streak: number;
  games_played: number;
  best_score: number;
  last_daily_number: number | null;
}

export type InsertOutcome =
  | { ok: true; row: StoredResult }
  | { ok: false; conflict: true; existing: StoredResult | null }
  /** The database's results window guard (ASX02) refused the row, e.g. the day rolled over. */
  | { ok: false; notLive: true };

export interface LoadedPuzzle {
  /** The puzzle, with the answer list that the run is replayed against. */
  puzzle: Puzzle;
  /**
   * Version of that answer list: the client's listVersion when answer_list_versions still has
   * it, otherwise the current answer_lists.version.
   */
  listVersion: number;
}

export interface SubmitDeps {
  /** Server receive time (epoch ms). */
  now(): number;
  getUser(token: string): Promise<AuthUser | null>;
  /**
   * The full puzzle, loaded with the service role, or null. With a listVersion, the answer list of
   * that version if it still exists (answer_list_versions), else the current list.
   */
  loadPuzzle(puzzleId: string, listVersion: number | null): Promise<LoadedPuzzle | null>;
  hasEntitlement(userId: string, entitlement: 'archive'): Promise<boolean>;
  insertResult(row: NewResultRow): Promise<InsertOutcome>;
  claimGuestStreak(userId: string, puzzleId: string, streak: number, maxStreak: number): Promise<void>;
  getProfileStats(userId: string): Promise<ProfileStats | null>;
  /** Engine replayRun(puzzle, attempts). May throw InvalidAttemptsError (-> 400). */
  replay(puzzle: Puzzle, attempts: Attempt[]): RunState;
  log(message: string, extra?: unknown): void;
}

export interface SubmitRequest {
  method: string;
  token: string | null;
  /** Size of the raw request body in bytes (checked before parsing). */
  bodyBytes: number;
  body: unknown;
}

interface ParsedBody {
  puzzleId: string;
  mode: PuzzleMode;
  attempts: Attempt[];
  startedAtMs: number;
  claim: boolean;
  guestStreak: { streak: number; maxStreak: number } | null;
  listVersion: number | null;
}

function parseBody(body: unknown): ParsedBody | string {
  if (!isRecord(body)) return 'Body must be a JSON object.';
  const { puzzleId, mode, attempts, startedAt, claim, guestStreak, listVersion } = body;
  if (typeof puzzleId !== 'string' || !UUID_RE.test(puzzleId)) return 'puzzleId must be a uuid.';
  if (mode !== 'daily' && mode !== 'archive') return "mode must be 'daily' or 'archive'.";
  if (typeof startedAt !== 'string') return 'startedAt must be an ISO timestamp.';
  const startedAtMs = Date.parse(startedAt);
  if (!Number.isFinite(startedAtMs)) return 'startedAt must be an ISO timestamp.';
  if (claim !== undefined && typeof claim !== 'boolean') return 'claim must be a boolean.';
  if (listVersion !== undefined && listVersion !== null && (!Number.isInteger(listVersion) || (listVersion as number) < 0)) {
    return 'listVersion must be a non-negative integer.';
  }

  const checked = validateAttempts(attempts, {
    maxAttempts: LIMITS.maxAttempts,
    maxInputLength: LIMITS.maxInputLength,
    maxAtMs: LIMITS.maxAtMs,
  });
  if (!checked.ok) return checked.reason;
  // Stricter than validateAttempts: sorted, non-empty input (the engine ignores empty submits,
  // so the client never records them), and the clock can only have grown by 5s per attempt.
  let prev = 0;
  for (const a of checked.attempts) {
    if (a.atMs < prev) return 'attempts must be sorted by atMs.';
    if (a.input.trim() === '') return 'attempt.input must not be empty.';
    if (a.atMs > 20_000 + 5_000 * checked.attempts.length) return 'attempt.atMs is implausibly large.';
    prev = a.atMs;
  }

  let gs: ParsedBody['guestStreak'] = null;
  if (guestStreak !== undefined && guestStreak !== null) {
    if (!isRecord(guestStreak) || !Number.isInteger(guestStreak.streak) || !Number.isInteger(guestStreak.maxStreak)) {
      return 'guestStreak must be { streak, maxStreak } integers.';
    }
    gs = { streak: Math.max(0, guestStreak.streak as number), maxStreak: Math.max(0, guestStreak.maxStreak as number) };
  }
  return {
    puzzleId,
    mode,
    attempts: checked.attempts,
    startedAtMs,
    claim: claim === true,
    guestStreak: gs,
    listVersion: typeof listVersion === 'number' ? listVersion : null,
  };
}

export function toResultDto(r: StoredResult) {
  return {
    id: r.id,
    puzzleId: r.puzzle_id,
    mode: r.mode,
    score: r.score,
    altitude: r.altitude,
    bestCombo: r.best_combo,
    chain: r.chain,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    createdAt: r.created_at,
  };
}

function toProfileDto(p: ProfileStats | null) {
  if (!p) return null;
  return {
    streak: p.streak,
    maxStreak: p.max_streak,
    gamesPlayed: p.games_played,
    bestScore: p.best_score,
    lastDailyNumber: p.last_daily_number,
  };
}

export async function handleSubmitResult(req: SubmitRequest, deps: SubmitDeps): Promise<HandlerResponse> {
  if (req.method !== 'POST') return fail(405, 'method_not_allowed', 'Use POST.');
  if (req.bodyBytes > LIMITS.maxBodyBytes) return fail(400, 'payload_too_large', 'That submission is too large.');
  if (!req.token) return fail(401, 'unauthorized', 'Sign in to save your result.');
  const user = await deps.getUser(req.token);
  if (!user) return fail(401, 'unauthorized', 'Your session has expired. Please sign in again.');
  if (user.isAnonymous) return fail(403, 'account_required', 'Create an account to save your result.');

  const body = parseBody(req.body);
  if (typeof body === 'string') return fail(400, 'invalid_request', body);

  const now = deps.now();
  const loaded = await deps.loadPuzzle(body.puzzleId, body.listVersion);
  if (!loaded) return fail(404, 'puzzle_not_found', 'That puzzle does not exist.');
  const { puzzle, listVersion } = loaded;

  // Access: daily = live only; archive = past only, with the 'archive' entitlement.
  const window = liveWindow(now);
  const isPast = puzzle.date < window.start;
  const isLive = !isPast && puzzle.date <= window.end;
  if (!isPast && !isLive) return fail(404, 'puzzle_not_found', 'That puzzle does not exist.');
  if (body.mode === 'daily') {
    if (!isLive) return fail(403, 'puzzle_not_live', "This puzzle is no longer today's puzzle.");
  } else {
    if (isLive) return fail(400, 'invalid_mode', "Today's puzzle must be submitted with mode 'daily'.");
    if (!(await deps.hasEntitlement(user.id, 'archive'))) return fail(403, 'archive_locked', 'The archive is locked.');
  }

  // Timing sanity: startedAt not in the future, not too old, (daily) not before the puzzle could
  // be live anywhere, and no attempt later than the time that has actually elapsed since startedAt.
  const slack = LIMITS.timingSlackMs;
  if (body.startedAtMs > now + slack) return fail(400, 'invalid_run', 'startedAt is in the future.');
  if (body.startedAtMs < now - LIMITS.maxRunAgeMs) return fail(400, 'invalid_run', 'That run is too old to submit.');
  if (body.mode === 'daily' && body.startedAtMs < dateToMs(puzzle.date) - 14 * 3_600_000 - slack) {
    return fail(400, 'invalid_run', 'That run started before the puzzle was available.');
  }
  const lastAtMs = body.attempts.length ? body.attempts[body.attempts.length - 1]!.atMs : 0;
  if (lastAtMs > now - body.startedAtMs + slack) {
    return fail(400, 'invalid_run', 'Attempt times are later than the time elapsed since the run started.');
  }

  if (body.listVersion !== null && body.listVersion !== listVersion) {
    deps.log('submit-result: client list version not found, replaying against current', {
      puzzleId: puzzle.id,
      client: body.listVersion,
      server: listVersion,
    });
  }

  // Authoritative replay.
  let state: RunState;
  try {
    state = deps.replay(puzzle, body.attempts);
  } catch (e) {
    if (e instanceof InvalidAttemptsError) return fail(400, 'invalid_request', e.message);
    throw e;
  }
  if (state.status !== 'ended' || state.deadline === null || state.startedAt === null) {
    return fail(400, 'invalid_run', 'The run did not end.');
  }
  // Attempts after the replayed deadline never counted: drop them and store what the engine
  // used (an exact prefix, since parseBody rejects everything the engine would ignore).
  const keptAttempts = body.attempts.slice(0, state.attempts.length);
  if (keptAttempts.length !== body.attempts.length) {
    deps.log('submit-result: dropped attempts after the deadline', {
      puzzleId: puzzle.id,
      dropped: body.attempts.length - keptAttempts.length,
    });
  }
  const durationMs = state.deadline - state.startedAt;
  const endedAtMs = body.startedAtMs + durationMs;
  if (endedAtMs > now + slack) return fail(400, 'invalid_run', 'That run has not finished yet.');

  const outcome = await deps.insertResult({
    user_id: user.id,
    puzzle_id: puzzle.id,
    mode: body.mode,
    score: state.score,
    altitude: state.chain.length,
    best_combo: state.bestComboStreak,
    chain: state.chain,
    attempts: keptAttempts,
    started_at: new Date(body.startedAtMs).toISOString(),
    ended_at: new Date(endedAtMs).toISOString(),
    list_version: listVersion,
    client_list_version: body.listVersion,
  });
  if (!outcome.ok && 'notLive' in outcome) {
    return fail(403, 'puzzle_not_live', "This puzzle is no longer today's puzzle.");
  }
  if (!outcome.ok) {
    return fail(409, 'already_played', "You've already played this puzzle.", {
      result: outcome.existing ? toResultDto(outcome.existing) : null,
    });
  }

  if (body.claim && body.mode === 'daily' && body.guestStreak) {
    await deps.claimGuestStreak(user.id, puzzle.id, body.guestStreak.streak, body.guestStreak.maxStreak);
  }
  const profile = await deps.getProfileStats(user.id);
  return ok({ result: toResultDto(outcome.row), profile: toProfileDto(profile), claimed: body.claim });
}

// Exported for tests.
export const _internal = { parseBody };
