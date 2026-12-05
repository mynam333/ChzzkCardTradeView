import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  db: {
    transaction: vi.fn(),
    get: vi.fn(),
    all: vi.fn(),
    run: vi.fn()
  },
  tx: {
    get: vi.fn(),
    all: vi.fn(),
    run: vi.fn()
  },
  lockEconomyChannels: vi.fn(),
  events: [] as string[]
}));

vi.mock('../services/db', () => ({
  getMysqlDb: () => mocks.db,
  getSqlDialect: () => 'postgres'
}));

vi.mock('../services/economyChannelLock', () => ({
  lockEconomyChannels: mocks.lockEconomyChannels
}));

vi.mock('../services/pointLedger', () => ({
  recordMysqlPointLedger: vi.fn()
}));

vi.mock('../services/assetEventLog', () => ({
  ensureMysqlAssetEventLogReady: vi.fn(),
  recordMysqlAssetEvent: vi.fn(),
  recordMysqlAssetEvents: vi.fn()
}));

import { MysqlStreamerRepository } from '../repositories/mysql/streamer.repository';

const normalizeSql = (sql: unknown) => String(sql).replace(/\s+/g, ' ').trim();

const offeredTrade = () => ({
  sender_id: 'sender',
  receiver_id: 'receiver',
  sender_offer: {
    cards: [
      { channel_id: 'channel-z', star: 0, count: 1 },
      { channel_id: 'channel-a', star: 1, count: 1 }
    ],
    point: 0
  },
  receiver_offer: {
    cards: [
      { channel_id: 'channel-b', star: 0, count: 1 },
      { channel_id: 'channel-a', star: 2, count: 1 }
    ],
    point: 0
  }
});

const streamerToRegister = () => ({
  channel_id: 'register-channel',
  name: '원자 등록 테스트',
  logo_url: 'https://example.com/logo.png',
  custom_image_url: null,
  custom_images: [],
  is_image_banned: false,
  follower_count: 1000,
  activity_score: 0,
  base_value: 1000,
  is_active: false,
  registered_by: 'registrar'
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.events.length = 0;
  mocks.db.transaction.mockImplementation(async (task: (tx: typeof mocks.tx) => Promise<unknown>) => task(mocks.tx));
  mocks.db.all.mockResolvedValue([]);
  mocks.tx.all.mockResolvedValue([]);
  mocks.db.run.mockResolvedValue({ insertId: 41, changes: 1, affectedRows: 1 });
  mocks.tx.run.mockResolvedValue({ insertId: 41, changes: 1, affectedRows: 1 });
  mocks.lockEconomyChannels.mockImplementation(async (_tx: unknown, channelIds: string[]) => {
    const normalized = [...new Set(channelIds)].sort();
    mocks.events.push(`streamer-lock:${normalized.join(',')}`);
    return normalized;
  });
});

describe('direct SQL repository economy-channel race guards', () => {

  it('does not insert a duplicate streamer after the economy lock revalidation finds the channel', async () => {
    const repository = new MysqlStreamerRepository();
    mocks.lockEconomyChannels.mockImplementation(async (_tx: unknown, channelIds: string[]) => {
      mocks.events.push('streamer-lock-and-exists-recheck');
      return [...channelIds];
    });

    await expect(repository.save(streamerToRegister()))
      .rejects.toThrow('STREAMER_ALREADY_EXISTS');

    expect(mocks.db.transaction).toHaveBeenCalledOnce();
    expect(mocks.lockEconomyChannels).toHaveBeenCalledWith(mocks.tx, ['register-channel']);
    expect(mocks.tx.run.mock.calls.some(([sql]) => /INSERT\s+INTO\s+streamers/i.test(String(sql))))
      .toBe(false);
  });

  it('rechecks the registration block after the economy lock and does not insert a blocked streamer', async () => {
    const repository = new MysqlStreamerRepository();
    mocks.lockEconomyChannels.mockImplementation(async () => {
      mocks.events.push('streamer-lock');
      return [];
    });
    mocks.tx.get.mockImplementation(async (sql: unknown) => {
      if (/FROM\s+streamer_registration_blocks/i.test(normalizeSql(sql))) {
        mocks.events.push('registration-block-recheck');
        return { blocked: 1 };
      }
      return undefined;
    });

    await expect(repository.save(streamerToRegister()))
      .rejects.toThrow('STREAMER_REGISTRATION_BLOCKED');

    expect(mocks.events).toEqual(['streamer-lock', 'registration-block-recheck']);
    expect(mocks.lockEconomyChannels.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.tx.get.mock.invocationCallOrder[0]);
    expect(mocks.tx.run.mock.calls.some(([sql]) => /INSERT\s+INTO\s+streamers/i.test(String(sql))))
      .toBe(false);
  });
});
