import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { initRepositories } from '../repositories';
import { __setSqliteDbForTest } from '../services/db';
import { notifyCardDeletionHolders } from '../services/cardDeletionNotifications';
import { publishNotification } from '../services/notificationStream';
import { sendPushToUser } from '../controllers/pushController';

vi.mock('../services/notificationStream', () => ({ publishNotification: vi.fn() }));
vi.mock('../controllers/pushController', () => ({ sendPushToUser: vi.fn().mockResolvedValue('sent') }));

it('persists individual receipts for hundreds of holders in batches before publishing them', async () => {
  let inserts = 0;
  const db = new Database(':memory:', { verbose: sql => {
    if (/^INSERT INTO notifications/i.test(String(sql).trim())) inserts++;
  } });
  try {
    db.exec(fs.readFileSync(path.join(__dirname, '../../../init-db.sql'), 'utf8'));
    db.pragma('foreign_keys = ON');
    __setSqliteDbForTest(db);
    initRepositories();
    const owners = Array.from({ length: 513 }, (_, i) => ({
      user_id: 'holder-' + i, deleted_count: i + 1, fragments_earned: i + 1, ticket_fragments: i % 3, tickets_granted: Math.floor(i / 3)
    }));
    const seed = db.prepare('INSERT INTO users(id, username) VALUES (?, ?)');
    for (const { user_id } of owners.slice(1)) seed.run(user_id, user_id);
    await notifyCardDeletionHolders(owners, 'inventory', owner => String(owner.deleted_count));
    expect(db.prepare('SELECT COUNT(*) AS n FROM notifications').get()).toEqual({ n: 512 });
    expect(db.prepare("SELECT body,link FROM notifications WHERE user_id='holder-512'").get()).toEqual({ body: '513', link: 'inventory' });
    expect(inserts).toBeLessThan(16);
    expect(publishNotification).toHaveBeenCalledTimes(512);
    expect(sendPushToUser).toHaveBeenCalledTimes(owners.length);
  } finally { __setSqliteDbForTest(null); db.close(); }
});
