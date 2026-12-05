import { expect } from 'vitest';
import type { IUserCardRepository } from '../../repositories/interfaces';

type FixtureDb = {
  run(sql: string): unknown;
  all(sql: string): any[] | Promise<any[]>;
};

export async function verifyBulkSale(db: FixtureDb, cards: Pick<IUserCardRepository, 'sellCardsAtomic'>) {
  await db.run("INSERT INTO users(id, username, ticket_fragments) VALUES ('bulk-seller','seller',2)");
  await db.run("INSERT INTO streamers(channel_id, name) VALUES ('bulk-channel','channel')");
  const values = Array.from({ length: 506 }, (_, i) =>
    `('bulk-seller','bulk-channel',${i + 1},${i === 2 ? 'NULL' : i < 504 ? 0 : 2})`);
  await db.run(`INSERT INTO user_cards(user_id,channel_id,serial_number,star) VALUES ${values.join(',')}`);
  await db.run("UPDATE user_cards SET is_locked=TRUE WHERE channel_id='bulk-channel' AND serial_number=1");
  await db.run("INSERT INTO shop_items(type,name,price) VALUES ('border','bulk-frame',0)");
  await db.run(`UPDATE user_cards SET border_item_id=(SELECT id FROM shop_items WHERE name='bulk-frame')
    WHERE channel_id='bulk-channel' AND serial_number=2`);
  await db.run("UPDATE user_cards SET is_hidden=TRUE WHERE channel_id='bulk-channel' AND serial_number=4");
  const first = { channelId: 'bulk-channel', star: 0, count: 501 };
  const second = { channelId: 'bulk-channel', star: 2, count: 1 };
  const ids = await db.all("SELECT id, serial_number FROM user_cards WHERE user_id='bulk-seller' ORDER BY id");

  await expect(cards.sellCardsAtomic('bulk-seller', 'short', [first, { ...second, count: 3 }]))
    .rejects.toThrow('CARD_SHORTAGE');
  expect(await db.all("SELECT id FROM user_cards WHERE user_id='bulk-seller'")).toHaveLength(506);
  expect(await db.all("SELECT id FROM asset_event_logs WHERE user_id='bulk-seller'")).toHaveLength(0);
  expect(await db.all("SELECT request_id FROM card_sale_receipts WHERE user_id='bulk-seller'")).toHaveLength(0);

  const result = await cards.sellCardsAtomic('bulk-seller', 'bulk', [first, second]);
  expect(result).toEqual({ fragments_earned: 502, tickets_granted: 168, ticket_fragments: 0 });
  expect(await cards.sellCardsAtomic('bulk-seller', 'bulk', [second, first])).toEqual(result);
  const remaining = await db.all("SELECT serial_number FROM user_cards WHERE user_id='bulk-seller' ORDER BY serial_number");
  expect(remaining.map(card => Number(card.serial_number))).toEqual([1, 2, 504, 506]);
  const logged = await db.all(`SELECT card_id, serial_number FROM asset_event_logs WHERE user_id='bulk-seller'
    AND channel_id='bulk-channel' AND source_type='card_sell' AND source_id='bulk' AND action='delete'
    AND reason='card_sell_delete' AND asset_type='card' AND quantity=1 ORDER BY card_id`);
  const expectedSold = ids.filter(card => ![1, 2, 504, 506].includes(Number(card.serial_number)));
  expect(logged.map(card => [Number(card.card_id), Number(card.serial_number)]))
    .toEqual(expectedSold.map(card => [Number(card.id), Number(card.serial_number)]));
  const [balance] = await db.all("SELECT bonus_free_draw_tickets, ticket_fragments FROM users WHERE id='bulk-seller'");
  expect(Number(balance.bonus_free_draw_tickets)).toBe(168);
  expect(Number(balance.ticket_fragments)).toBe(0);
}
