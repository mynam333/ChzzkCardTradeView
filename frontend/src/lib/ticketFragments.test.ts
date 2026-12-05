import { expect, it } from 'vitest';
import { cardSaleText, fragmentBalanceText, previewCardSale } from './ticketFragments';

it.each([
  [0, 1, 0, 1],
  [1, 1, 0, 2],
  [2, 1, 1, 0],
  [0, 6, 2, 0],
  [1, 6, 2, 1],
  [2, 4, 2, 0]
])('previews %i starting fragments and %i cards', (balance, cards, tickets, remainder) => {
  expect(previewCardSale(balance, cards)).toEqual({
    fragments_earned: cards, tickets_granted: tickets, ticket_fragments: remainder
  });
});

it('labels the current balance and confirmed result with units', () => {
  expect(fragmentBalanceText(2)).toBe('티켓 조각 2/3 · 1개 더 모으면 무료 뽑기권 1장');
  expect(cardSaleText({ fragments_earned: 4, tickets_granted: 2, ticket_fragments: 0 }))
    .toBe('4장 판매 · 무료 뽑기권 2장 획득 · 남는 조각 0개');
});
