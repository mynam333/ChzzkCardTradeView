import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  db: {
    all: vi.fn()
  }
}));

vi.mock('../services/db', () => ({
  getMysqlDb: () => mocks.db,
  getSqlDialect: () => 'postgres'
}));

import { MysqlUserCardRepository } from '../repositories/mysql/userCard.repository';
import { compactUserCards } from '../services/userCardsCompactService';

describe('MysqlUserCardRepository PostgreSQL id normalization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads shared equipped artwork once and preserves missing items, font fields, and compact snapshots', async () => {
    const card = { user_id: 'owner', channel_id: 'one', border_item_id: '9', name_effect_item_id: '8' };
    mocks.db.all.mockResolvedValueOnce([{ ...card, id: '1' }, { ...card, id: '2' }, { ...card, id: '3', border_item_id: 17 }])
      .mockResolvedValueOnce([
        { id: '9', name: 'frame', style_json: 'frame-style' },
        { id: '8', name: 'name', style_json: 'name-style', font_url: '/font.woff2', font_family: 'Fixture' }
      ]);
    const cards = await new MysqlUserCardRepository().findByUserId('owner');
    expect(mocks.db.all.mock.calls).toHaveLength(2);
    expect(mocks.db.all.mock.calls[0][0]).not.toMatch(/shop_items|style_json/);
    expect(mocks.db.all.mock.calls[1].slice(1)).toEqual(['9', '8', '17']);
    expect(cards[0].border).toBe(cards[1].border);
    expect(cards[0].name_effect).toBe(cards[2].name_effect);
    expect(cards[2].border).toBeNull();
    expect(compactUserCards(cards).cosmetics).toEqual([
      { kind: 'border', value: { id: '9', name: 'frame', style_json: 'frame-style' } },
      { kind: 'name_effect', value: { id: '8', name: 'name', style_json: 'name-style', font_url: '/font.woff2', font_family: 'Fixture' } }
    ]);
  });

  it('returns bigint-style string card ids as numbers and preserves them in compact responses', async () => {
    mocks.db.all.mockResolvedValue([{
      id: '900719',
      user_id: 'user-1',
      channel_id: 'channel-1',
      serial_number: 7,
      star: 2,
      border_item_id: null,
      name_effect_item_id: null,
      is_hidden: false,
      is_locked: false,
      favorite_order: null,
      favorite_at: null,
      acquired_at: '2026-11-07T00:00:00.000Z',
      streamer_name: 'Streamer',
      streamer_logo: null,
      streamer_custom_image: null,
      sci1: null,
      sci2: null,
      sci3: null,
      sci4: null,
      sci5: null,
      streamer_base_value: 100,
      streamer_follower: 200,
      streamer_is_active: true,
      streamer_is_image_banned: false,
      streamer_serial: 1,
      border_id: null,
      name_id: null
    }]);

    const cards = await new MysqlUserCardRepository().findByUserId('user-1');

    expect(cards).toHaveLength(1);
    expect(cards[0].id).toBe(900719);
    expect(typeof cards[0].id).toBe('number');

    const compact = compactUserCards(cards);
    expect(compact.cards[0].id).toBe(900719);
    expect(typeof compact.cards[0].id).toBe('number');
  });
});
