import { describe, expect, it, vi } from 'vitest';
import { type DeleteAccountDeps, handleDeleteAccount } from './handler.ts';

const USER = { id: 'u-1', email: 'alice@ascend.test', isAnonymous: false };

function makeDeps(over: Partial<DeleteAccountDeps> = {}) {
  const deps: DeleteAccountDeps = {
    getUser: async (t) => (t === 'good' ? USER : t === 'anon' ? { ...USER, id: 'anon-1', isAnonymous: true } : null),
    deleteUser: vi.fn(async () => {}),
    log: vi.fn(),
    ...over,
  };
  return deps;
}

const post = (body: unknown, token: string | null = 'good') => ({ method: 'POST', token, body });

describe('delete-account', () => {
  it('405 for non-POST', async () => {
    const deps = makeDeps();
    expect((await handleDeleteAccount({ method: 'GET', token: 'good', body: null }, deps)).status).toBe(405);
    expect(deps.deleteUser).not.toHaveBeenCalled();
  });

  it('401 without a valid token', async () => {
    const deps = makeDeps();
    expect((await handleDeleteAccount(post({ confirm: true }, null), deps)).status).toBe(401);
    expect((await handleDeleteAccount(post({ confirm: true }, 'expired'), deps)).status).toBe(401);
    expect(deps.deleteUser).not.toHaveBeenCalled();
  });

  it.each([[undefined], [{}], [{ confirm: 'yes' }], [{ confirm: false }], ['confirm']])('400 without { confirm: true } (%j)', async (body) => {
    const deps = makeDeps();
    expect(await handleDeleteAccount(post(body), deps)).toMatchObject({ status: 400, body: { error: 'confirmation_required' } });
    expect(deps.deleteUser).not.toHaveBeenCalled();
  });

  it('deletes only the caller', async () => {
    const deps = makeDeps();
    const res = await handleDeleteAccount(post({ confirm: true, userId: 'someone-else' }), deps);
    expect(res).toMatchObject({ status: 200, body: { deleted: true } });
    expect(deps.deleteUser).toHaveBeenCalledTimes(1);
    expect(deps.deleteUser).toHaveBeenCalledWith('u-1');
  });

  it('anonymous (guest) users can delete themselves too', async () => {
    const deps = makeDeps();
    expect((await handleDeleteAccount(post({ confirm: true }, 'anon'), deps)).status).toBe(200);
    expect(deps.deleteUser).toHaveBeenCalledWith('anon-1');
  });

  it('propagates admin API failures (the wrapper turns them into a generic 500)', async () => {
    const deps = makeDeps({ deleteUser: async () => { throw new Error('boom'); } });
    await expect(handleDeleteAccount(post({ confirm: true }), deps)).rejects.toThrow('boom');
  });
});
