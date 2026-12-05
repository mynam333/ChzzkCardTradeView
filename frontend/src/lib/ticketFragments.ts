export interface CardSaleResult {
  fragments_earned: number;
  tickets_granted: number;
  ticket_fragments: number;
}

export function previewCardSale(balance: number, count: number): CardSaleResult {
  const total = balance + count;
  return {
    fragments_earned: count,
    tickets_granted: Math.floor(total / 3),
    ticket_fragments: total % 3
  };
}

export function fragmentBalanceText(balance = 0) {
  return `티켓 조각 ${balance}/3 · ${3 - balance}개 더 모으면 무료 뽑기권 1장`;
}

export function cardSaleText(result: CardSaleResult) {
  return `${result.fragments_earned}장 판매 · 무료 뽑기권 ${result.tickets_granted}장 획득 · 남는 조각 ${result.ticket_fragments}개`;
}
