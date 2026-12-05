import { createHash } from 'node:crypto';
import type { CardSaleItem, CardSaleResult } from '../repositories/interfaces';

export function fragmentReward(remainder: number, earned: number): CardSaleResult {
  const total = Number(remainder) + earned;
  return { fragments_earned: earned, ticket_fragments: total % 3, tickets_granted: Math.floor(total / 3) };
}

export function saleFingerprint(actions: CardSaleItem[]) {
  const sorted = actions.map(({ channelId, star, count }) => [channelId, star, count])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'en') || Number(a[1]) - Number(b[1]));
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
}

export function replaySale(receipt: CardSaleResult & { fingerprint: string }, fingerprint: string): CardSaleResult {
  if (receipt.fingerprint !== fingerprint) throw new Error('REQUEST_ID_CONFLICT');
  return {
    fragments_earned: Number(receipt.fragments_earned),
    ticket_fragments: Number(receipt.ticket_fragments),
    tickets_granted: Number(receipt.tickets_granted)
  };
}
