import type { CardSaleResult } from '../repositories/interfaces';

export type CardDeletionUserCompensation = CardSaleResult & { user_id: string; deleted_count: number };
export type CardDeletionCompensationResult = {
  affected_users: number;
  cards_removed: number;
  total_fragments_earned: number;
  total_free_draw_tickets_granted: number;
  users: CardDeletionUserCompensation[];
};

export function formatCardDeletionCompensationSummary(result: Pick<CardDeletionCompensationResult,
  'total_fragments_earned' | 'total_free_draw_tickets_granted'>) {
  return `티켓 조각 ${result.total_fragments_earned.toLocaleString()}개 (무료 뽑기권 ${result.total_free_draw_tickets_granted.toLocaleString()}장 전환)`;
}

export function formatCardDeletionCompensationReward(reward: CardDeletionUserCompensation) {
  return `티켓 조각 ${reward.fragments_earned}개 (무료 뽑기권 ${reward.tickets_granted}장 전환, 남은 조각 ${reward.ticket_fragments}개)`;
}

export function formatCardDeletionCompensationBody(streamerName: string, reward: CardDeletionUserCompensation) {
  return `'${streamerName}' 카드 ${reward.deleted_count}장이 삭제되어 ${formatCardDeletionCompensationReward(reward)}를 지급했습니다.`;
}
