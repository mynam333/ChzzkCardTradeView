import type { AppNotification, NotificationRecipient } from '../repositories/interfaces';
import { buildNotificationBatch } from '../repositories/notificationBatch';
import { contestDb, rows, write, type ContestQuery } from './contestDb';
import { getSqlDialect } from './db';
import { publishNotification } from './notificationStream';

// Store the inbox items in the same transaction as the decision. Never deliver
// an event to an open tab until the decision and all its notifications commit.
export async function withContestNotifications(task: () => ContestQuery<AppNotification[]>) {
  const notifications = await contestDb(true, task);
  for (const item of notifications) publishNotification(item);
  return { ok: true };
}

export function* contestNotices(
  id: string, event: 'review' | 'schedule' | 'result', title: string, recipients: NotificationRecipient[]
): ContestQuery<AppNotification[]> {
  const group = `contest:${id}:${event}`;
  const link = `contests?id=${encodeURIComponent(id)}`;
  const saved: AppNotification[] = [];
  // A revised decision replaces the old reason even if its notice was read or hidden.
  // WHERE TRUE separates the SELECT's JOIN from SQLite's ON CONFLICT clause.
  const revise = getSqlDialect() === 'mysql'
    ? ' ON DUPLICATE KEY UPDATE title=VALUES(title), body=VALUES(body), is_read=FALSE, deleted_at=NULL, created_at=UTC_TIMESTAMP()'
    : ` WHERE TRUE ON CONFLICT(user_id, group_key) WHERE group_key IS NOT NULL DO UPDATE SET
        title=excluded.title, body=excluded.body, is_read=FALSE, deleted_at=NULL, created_at=CURRENT_TIMESTAMP`;
  for (let i = 0; i < recipients.length; i += 100) {
    const batch = recipients.slice(i, i + 100);
    const { sql, params } = buildNotificationBatch(batch, title, link, group);
    yield* write(sql + (event === 'review' ? revise : ''), ...params);
    const items = yield* rows<AppNotification>(
      `SELECT * FROM notifications WHERE group_key=? AND user_id IN (${batch.map(() => '?').join(',')})`,
      group, ...batch.map(r => r.user_id)
    );
    for (const item of items) saved.push({ ...item, is_read: false });
  }
  return saved;
}

const kst = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

export function votingNotice(title: string, start: number, end: number, limit: number) {
  return `「${title}」 투표 기간은 ${kst.format(start)}부터 ${kst.format(end)}까지입니다(KST). 한 사람당 최대 ${limit}표를 행사할 수 있습니다.`;
}
