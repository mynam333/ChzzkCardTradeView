import { apiFetch } from './api';
import type { UserTitle } from './types';

export interface SessionUser {
  id: string;
  username: string;
  avatarUrl: string;
  role: 'USER' | 'ADMIN';
  statusMessage?: string | null;
  titles: UserTitle[];
  ownedTitles: UserTitle[];
  point: number;
  lastFreeDraw: string | null;
  freeDrawTickets: number;
  bonusFreeDrawTickets: number;
  ticketFragments: number;
  freeDrawMaxStack: number;
  representativeCardChannelId: string | null;
  representativeCardStar: number | null;
  drawCost: number;
  freeDrawInterval: number;
  isFreeDrawEligible: boolean;
  nextFreeDrawAt: string | null;
  interactionRestrictedUntil: string | null;
}

export async function readSessionUser(signal: AbortSignal): Promise<SessionUser | null> {
  const response = await apiFetch('/users/me', { signal, cache: 'no-store' });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(`Session check failed (${response.status})`);
  const data = await response.json();
  if (!data || typeof data.id !== 'string' || !data.id) throw new Error('Missing session user');
  return {
    id: data.id,
    username: data.username,
    avatarUrl: data.avatarUrl,
    role: data.role,
    statusMessage: data.statusMessage ?? null,
    titles: data.titles || [],
    ownedTitles: data.ownedTitles || data.titles || [],
    point: data.point,
    lastFreeDraw: data.lastFreeDraw,
    freeDrawTickets: data.freeDrawTickets ?? 0,
    ticketFragments: data.ticketFragments ?? 0,
    bonusFreeDrawTickets: data.bonusFreeDrawTickets ?? 0,
    freeDrawMaxStack: data.freeDrawMaxStack ?? 1,
    representativeCardChannelId: data.representativeCardChannelId ?? null,
    representativeCardStar: data.representativeCardStar ?? null,
    drawCost: data.drawCost ?? 10000,
    freeDrawInterval: data.freeDrawInterval ?? 24,
    isFreeDrawEligible: !!data.isFreeDrawEligible,
    nextFreeDrawAt: data.nextFreeDrawAt ?? null,
    interactionRestrictedUntil: data.interactionRestrictedUntil ?? null
  };
}

export function createSessionRefresh<T>(
  read: (signal: AbortSignal) => Promise<T | null>,
  onConfirmed: (user: T | null) => void,
  onUnavailable: () => void
) {
  let active: AbortController | undefined;
  let pending: Promise<void> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = 3000;

  function refresh(): Promise<void> {
    if (pending) return pending;
    clearTimeout(retryTimer);
    const request = new AbortController();
    active = request;
    const timeout = setTimeout(() => request.abort(), 10_000);
    pending = read(request.signal).then((user) => {
      if (active !== request) return;
      request.signal.throwIfAborted();
      retryDelay = 3000;
      onConfirmed(user);
    }).catch(() => {
      if (active !== request) return;
      onUnavailable();
      retryTimer = setTimeout(refresh, retryDelay);
      retryDelay = Math.min(60_000, retryDelay * 2);
    }).finally(() => {
      clearTimeout(timeout);
      if (active === request) {
        active = undefined;
        pending = undefined;
      }
    });
    return pending;
  }

  function cancel() {
    clearTimeout(retryTimer);
    active?.abort();
    active = undefined;
    pending = undefined;
    retryDelay = 3000;
  }

  return { refresh, cancel };
}
