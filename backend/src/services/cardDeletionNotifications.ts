import { randomUUID } from 'node:crypto';
import { sendPushToUser } from '../controllers/pushController';
import { notificationRepository } from '../repositories';
import type { CardDeletionUserCompensation } from './cardDeletionCompensation';
import { publishNotification } from './notificationStream';

const HOLDERS_PER_BATCH = 64;

export async function notifyCardDeletionHolders(
  owners: CardDeletionUserCompensation[], link: 'inventory' | 'shop',
  formatBody: (owner: CardDeletionUserCompensation) => string
) {
  const title = '보유 카드 삭제 및 보상 지급';
  const groupKey = 'card-deletion:' + randomUUID();
  for (let offset = 0; offset < owners.length; offset += HOLDERS_PER_BATCH) {
    const recipients = owners.slice(offset, offset + HOLDERS_PER_BATCH).map(owner => ({
      user_id: owner.user_id,
      body: formatBody(owner)
    }));
    try {
      const notifications = await notificationRepository.createForUsers(recipients, title, link, groupKey);
      for (const notification of notifications) publishNotification(notification);
    } catch (error) {
      // Settlement has already committed. Keep notifying the remaining holders.
      console.warn('[CardDeletion] 보상 인게임 알림 저장 실패', { count: recipients.length, error });
    }
    for (const recipient of recipients) {
      void sendPushToUser(recipient.user_id, title, recipient.body, '/' + link).catch(() => undefined);
    }
  }
}
