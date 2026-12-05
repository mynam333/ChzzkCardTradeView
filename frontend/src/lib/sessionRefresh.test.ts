import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionRefresh, readSessionUser } from './sessionRefresh';

const me = { id: 'user-1', username: 'tester', role: 'USER' };

describe('session refresh', () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const confirmed = vi.fn();
  const unavailable = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetch);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('keeps a cold start unresolved through network and DB errors, then confirms the cookie', async () => {
    fetch.mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(Response.json({ error: 'AuthServiceBusy' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json(me));
    const check = createSessionRefresh(readSessionUser, confirmed, unavailable);
    await Promise.all([check.refresh(), check.refresh()]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(confirmed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(confirmed).not.toHaveBeenCalled();
    expect(unavailable).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(6000);
    expect(confirmed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(me));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(3);
    check.cancel();
  });

  it('keeps a confirmed profile on an outage and signs out on a subsequent 401', async () => {
    fetch.mockResolvedValueOnce(Response.json(me))
      .mockResolvedValueOnce(new Response('', { status: 502 }))
      .mockResolvedValueOnce(new Response('', { status: 401 }));
    const check = createSessionRefresh(readSessionUser, confirmed, unavailable);
    await check.refresh();
    await check.refresh();
    expect(confirmed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(me));
    await vi.advanceTimersByTimeAsync(3000);
    expect(confirmed).toHaveBeenLastCalledWith(null);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(3);
    check.cancel();
  });

  it.each([200, 401, 503])('discards a late %s after logout or a new login', async (status) => {
    let complete!: (response: Response) => void;
    fetch.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
    const check = createSessionRefresh(readSessionUser, confirmed, unavailable);
    const old = check.refresh();
    check.cancel();
    fetch.mockResolvedValueOnce(Response.json({ ...me, id: 'new-login' }));
    await check.refresh();
    complete(Response.json(me, { status }));
    await old;
    expect(confirmed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'new-login' }));
    expect(unavailable).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    check.cancel();
  });

  it('bounds a stalled body read and cancels the queued retry on logout', async () => {
    fetch.mockImplementationOnce(async (_url, init) => ({
      ok: true,
      status: 200,
      json: () => new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
      })
    } as Response));
    const check = createSessionRefresh(readSessionUser, confirmed, unavailable);
    const stalled = check.refresh();
    await vi.advanceTimersByTimeAsync(10_000);
    await stalled;
    expect(unavailable).toHaveBeenCalledOnce();
    expect(confirmed).not.toHaveBeenCalled();
    check.cancel();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
