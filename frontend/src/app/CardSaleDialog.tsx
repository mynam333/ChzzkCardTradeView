'use client';

import React, { useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { cardSaleText, fragmentBalanceText, previewCardSale, type CardSaleResult } from '@/lib/ticketFragments';

export interface SaleGroup {
  channelId: string;
  name: string;
  star: number;
  available: number;
  initialCount: number;
}

interface Props {
  groups: SaleGroup[];
  userId: string;
  balance: number;
  onClose: () => void;
  onSold: (result: CardSaleResult) => void;
}

const PAGE_SIZE = 60;

export function CardSaleDialog({ groups, userId, balance, onClose, onSold }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState(0);
  const [quantities, setQuantities] = useState(() => groups.map(group => group.initialCount));
  const count = quantities.reduce((total, quantity) => total + quantity, 0);
  const pageCount = Math.ceil(groups.length / PAGE_SIZE);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => { heading.current?.focus(); }, [confirming]);

  const changeCount = (index: number, value: number) => {
    const quantity = Math.max(0, Math.min(groups[index].available, Math.floor(value) || 0));
    setQuantities(previous => previous.map((current, i) => i === index ? quantity : current));
  };

  const sell = async () => {
    if (sending.current || count === 0) return;
    const items = groups.map(({ channelId, star }, index) => ({ channelId, star, count: quantities[index] }))
      .filter(item => item.count > 0)
      .sort((a, b) => a.channelId.localeCompare(b.channelId) || a.star - b.star);
    const storageKey = `chikapo:pending-sale:${userId}:${JSON.stringify(items)}`;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      // Keep a lost-response retry tied to the same sale even after a page reload.
      const requestId = sessionStorage.getItem(storageKey) || crypto.randomUUID();
      sessionStorage.setItem(storageKey, requestId);
      const response = await apiFetch('/cards/sell', {
        method: 'POST',
        body: JSON.stringify({ request_id: requestId, items })
      });
      const result = await response.json();
      if (!response.ok) {
        if (response.status >= 500) throw new Error();
        sessionStorage.removeItem(storageKey);
        setUncertain(false);
        setError(result.message || '현재 보유량을 확인하고 다시 시도해 주세요.');
        return;
      }
      if (![result.fragments_earned, result.tickets_granted, result.ticket_fragments].every(Number.isSafeInteger)) throw new Error();
      sessionStorage.removeItem(storageKey);
      onSold(result);
    } catch {
      setUncertain(true);
      setError('판매 결과를 확인하지 못했습니다. 다시 확인하면 같은 요청의 결과를 받습니다.');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} aria-labelledby="sale-title" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
      className="fixed inset-0 m-auto max-h-[88dvh] w-[min(92vw,32rem)] overflow-y-auto rounded-2xl border border-border bg-card p-5 text-foreground shadow-2xl backdrop:bg-black/65">
      <h3 ref={heading} tabIndex={-1} id="sale-title" className="text-base font-black">
        {confirming ? '카드 판매 최종 확인' : '카드 시스템 판매'}
      </h3>
      <p className="mt-2 text-sm">카드 1장당 티켓 조각 1개를 받습니다. 조각 3개를 모으면 무료 뽑기권 1장이 지급됩니다.</p>
      <p className="mt-2 text-xs text-muted-foreground">{fragmentBalanceText(balance)}</p>
      {!confirming && (
        <>
          <div data-testid="bulk-sell-list" className="my-4 max-h-60 space-y-2 overflow-y-auto">
            {groups.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((group, offset) => {
              const index = page * PAGE_SIZE + offset;
              const label = `${group.name} ${group.star}성`;
              return (
                <div key={`${group.channelId}#${group.star}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-secondary/55 p-3">
                  <label htmlFor={`sale-count-${index}`} className="min-w-0 break-words text-sm font-bold">{label}
                    <span className="block text-xs font-normal text-muted-foreground">판매 가능 {group.available}장</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <input id={`sale-count-${index}`} aria-label={`${label} 판매 수량`} type="number" min={0} max={group.available}
                      value={quantities[index]} onChange={event => changeCount(index, Number(event.target.value))}
                      className="w-16 rounded-md border border-border bg-background px-2 py-1.5 text-center text-sm" />
                    <button type="button" onClick={() => changeCount(index, group.available)} className="rounded-md bg-card px-2 py-1.5 text-xs">최대</button>
                  </div>
                </div>
              );
            })}
          </div>
          {pageCount > 1 && <nav aria-label="판매 카드 페이지" className="flex items-center justify-center gap-3 text-xs">
            <button disabled={!page} onClick={() => setPage(page - 1)}>이전</button>
            <span>{page + 1} / {pageCount}</span>
            <button disabled={page === pageCount - 1} onClick={() => setPage(page + 1)}>다음</button>
          </nav>}
        </>
      )}
      <p role="status" aria-atomic="true" className="my-4 rounded-xl bg-primary/10 p-3 text-sm font-bold">{cardSaleText(previewCardSale(balance, count))}</p>
      {confirming && <p className="text-xs text-muted-foreground">판매한 카드는 복구할 수 없습니다.</p>}
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      <div className="mt-5 flex justify-end gap-2 text-sm font-bold">
        <button type="button" disabled={busy} onClick={() => {
          if (confirming && !uncertain) { setConfirming(false); setError(''); }
          else onClose();
        }} className="rounded-lg bg-secondary px-4 py-2">{confirming && !uncertain ? '돌아가기' : '닫기'}</button>
        <button type="button" disabled={!count || busy} onClick={() => confirming ? void sell() : setConfirming(true)}
          className="rounded-lg bg-primary px-4 py-2 text-primary-foreground disabled:opacity-50">
          {busy ? '확인 중…' : uncertain ? '판매 결과 다시 확인' : confirming ? `${count}장 판매 확정` : '판매 확인'}
        </button>
      </div>
    </dialog>
  );
}
