import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamerScheduleResult } from '../repositories/interfaces';

const mocks = vi.hoisted(() => ({
  getSupabaseClient: vi.fn()
}));

vi.mock('../services/db', () => ({
  getSupabaseClient: mocks.getSupabaseClient
}));

import { SupabaseStreamerRepository } from '../repositories/supabase/streamer.repository';

const createScheduleResult = (channelId: string): StreamerScheduleResult => ({
  channel_id: channelId,
  add_minutes: 0,
  add_broadcast_count: 0,
  is_active: false,
  follower_count: 0
});

describe('SupabaseStreamerRepository.bulkApplyScheduleResults', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('propagates failure of the profile batch so the scheduler can retry', async () => {
    const error = { message: 'statement timeout' };
    const rpc = vi.fn().mockResolvedValue({ error });
    mocks.getSupabaseClient.mockReturnValue({ rpc });
    const results = [createScheduleResult('channel-1'), createScheduleResult('channel-2')];
    await expect(new SupabaseStreamerRepository().bulkApplyScheduleResults(results)).rejects.toBe(error);
    expect(rpc).toHaveBeenCalledWith('bulk_apply_streamer_schedule', { p_updates: results });
  });
});
