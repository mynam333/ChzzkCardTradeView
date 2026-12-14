import { afterEach, describe, expect, it, vi } from 'vitest';

const streamers = vi.hoisted(() => ({ findByIds: vi.fn(), findById: vi.fn() }));
vi.mock('../repositories', () => ({ streamerRepository: streamers }));
vi.mock('../services/achievementService', () => ({ recordAchievementEvent: vi.fn() }));

import { searchChzzkStreamer } from '../controllers/playController';

async function search(ids: string[]) {
  const data = ids.map(channelId => ({
    channel: { channelId, channelName: '달빛', channelImageUrl: 'https://example.com/avatar.png', followerCount: 500 }
  }));
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ content: { data } })));
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  await searchChzzkStreamer({ query: { keyword: '달빛' } } as any, res as any);
  expect(res.status).toHaveBeenCalledWith(200);
  return res.json.mock.calls[0][0];
}

describe('streamer registration search', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('checks registration by channel ID in one batch and preserves search order for identical names', async () => {
    streamers.findByIds.mockResolvedValueOnce([{ channel_id: 'registered', name: '이전 이름' }]);
    const results = await search(['new', 'registered']);
    expect(results).toMatchObject([
      { channelId: 'new', channelName: '달빛', isRegistered: false },
      { channelId: 'registered', channelName: '달빛', isRegistered: true }
    ]);
    expect(streamers.findByIds).toHaveBeenCalledExactlyOnceWith(['new', 'registered']);
    expect(streamers.findById).not.toHaveBeenCalled();
  });

  it('skips database lookups when CHZZK returns no channels', async () => {
    expect(await search([])).toEqual([]);
    expect(streamers.findByIds).not.toHaveBeenCalled();
    expect(streamers.findById).not.toHaveBeenCalled();
  });
});
