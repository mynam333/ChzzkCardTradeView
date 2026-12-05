import type { NotificationRecipient } from './interfaces';

export function buildNotificationBatch(recipients: NotificationRecipient[], title: string, link: string, groupKey: string) {
  // Joining the users table skips accounts removed after the financial transaction.
  const input = recipients.map(() => 'SELECT ? AS user_id, ? AS body').join(' UNION ALL ');
  const sql = 'INSERT INTO notifications (user_id, title, body, link, group_key) '
    + 'SELECT u.id, ?, r.body, ?, ? FROM (' + input + ') r JOIN users u ON u.id = r.user_id';
  const params = [title, link, groupKey, ...recipients.flatMap(r => [r.user_id, r.body])];
  return { sql, params };
}
