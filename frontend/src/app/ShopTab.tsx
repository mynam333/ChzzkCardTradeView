'use client';

import React, { useRef, useState, useEffect } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { AnimatePresence, motion } from 'motion/react';
import { fragmentBalanceText } from '@/lib/ticketFragments';
import { useApp } from './AppContext';
import { fuzzyScore } from '@/lib/search';
import { apiFetch } from '@/lib/api';
import { isDesktopEasterEggSurface, resolveEasterEggTerminalCode } from '@/lib/easterEgg';
import { CosmeticName } from './CosmeticName';
import { CardPreview } from './CardPreview';
import { PackThumbnail, StickerPackDialog } from './StickerPackDialog';
import { parseStickerPack } from '@/lib/stickers';
import type { ShopItem } from '@/lib/types';
import { Sparkles, Coins, ShoppingBag, Store, Search, ChevronLeft, ChevronRight, Layers, Ticket, Hourglass, BadgePercent, Sticker } from 'lucide-react';
import { parseAppDate } from '@/lib/time';
import { useStreamerLiveStatuses } from '@/lib/streamerLiveStatus';

const isShopCategory = (value: unknown): value is ShopItem['type'] =>
  value === 'border' || value === 'name_effect' || value === 'sticker_pack';

const getShopSaleState = (item: ShopItem, now = Date.now()) => {
  const startMs = parseAppDate(item.sale_start_at)?.getTime() ?? NaN;
  const endMs = parseAppDate(item.sale_end_at)?.getTime() ?? NaN;
  const total = Math.max(0, Number(item.limited_total_quantity || 0));
  const sold = Math.max(0, Number(item.sold_quantity || 0));
  const isLimited = Number.isFinite(startMs) || Number.isFinite(endMs) || total > 0;
  const notStarted = Number.isFinite(startMs) && now < startMs;
  const ended = Number.isFinite(endMs) && now > endMs;
  const totalSoldOut = total > 0 && sold >= total;
  const targetMs = notStarted ? startMs : Number.isFinite(endMs) ? endMs : NaN;
  const leftMs = Number.isFinite(targetMs) ? Math.max(0, targetMs - now) : NaN;
  return { isLimited, notStarted, ended, total, sold, totalSoldOut, leftMs };
};

const getShopListedTime = (item: ShopItem) =>
  parseAppDate(item.listed_at || item.created_at)?.getTime() ?? 0;

const getPurchaseLabel = (sale: ReturnType<typeof getShopSaleState>, soldOut: boolean, buying: boolean) => {
  if (sale.notStarted) return '판매 예정';
  if (sale.ended) return '판매 종료';
  if (sale.totalSoldOut) return '품절';
  if (soldOut) return '구매 완료';
  return buying ? '구매 중...' : '구매';
};

const formatSaleLeft = (ms: number) => {
  if (!Number.isFinite(ms)) return '';
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (days > 0) return `${days}일 ${hours}시간`;
  if (hours > 0) return `${hours}시간 ${minutes}분`;
  return `${minutes}분`;
};

const formatStreamerSerial = (streamer: { serial_number?: number | null } | null | undefined): string =>
  streamer?.serial_number == null
    ? '----'
    : String(streamer.serial_number).padStart(4, '0');

const GACHA_PARTICLES = Array.from({ length: 28 }, (_, i) => {
  const x = Math.cos(i * 1.74) * (54 + (i % 6) * 15);
  const y = Math.sin(i * 2.18) * (42 + (i % 5) * 13);
  return {
    id: i,
    x,
    y,
    x2: x * 1.24,
    y2: y * 1.24,
    size: 3 + (i % 4) * 1.5,
    delay: (i % 9) * 0.08,
    duration: 1.3 + (i % 5) * 0.16
  };
});

export const ShopTab: React.FC = () => {
  const { user, updatePoints, refreshUserData, toast, setActiveTab } = useApp();
  const { isStreamerLive } = useStreamerLiveStatuses(true);

  const searchParams = useSearchParams();
  const router = useRouter();

  // ---- 가챠(소환) ----
  const [isDrawing, setIsDrawing] = useState(false);
  const [drawingCount, setDrawingCount] = useState<1 | 10>(1);
  const [drawnCard, setDrawnCard] = useState<any | null>(null);
  const [drawnCards, setDrawnCards] = useState<any[]>([]);

  // ---- 상점 ----
  const [items, setItems] = useState<ShopItem[]>([]);
  const [owned, setOwned] = useState<Record<number, number>>({});
  const [purchased, setPurchased] = useState<Record<number, number>>({});
  const [cosmeticPage, setCosmeticPage] = useState(1);
  const [previewCosmetic, setPreviewCosmetic] = useState<ShopItem | null>(null);

  const [nowTs, setNowTs] = useState(() => Date.now());
  const shopRefreshTimerRef = useRef<number | null>(null);
  const lastShopRefreshAtRef = useRef(0);
  const hasShopCountdown = React.useMemo(
    () => items.some((item) => item.sale_start_at || item.sale_end_at),
    [items]
  );

  // URL category 쿼리 파라미터를 기반으로 초기 shopType 결정
  const categoryParam = searchParams.get('category');
  const initialShopType = isShopCategory(categoryParam) ? categoryParam : 'border';

  const [shopType, setShopType] = useState<ShopItem['type']>(initialShopType);
  const [shopSearch, setShopSearch] = useState('');
  const [shopSort, setShopSort] = useState<'latest' | 'price_asc' | 'price_desc' | 'name_asc'>('latest');
  const [buying, setBuying] = useState<number | null>(null);

  // 외부(뒤로가기 등)에서 URL 파라미터가 바뀔 때 상태 동기화
  useEffect(() => {
    const param = searchParams.get('category');
    setShopType(isShopCategory(param) ? param : 'border');
  }, [searchParams]);

  // 카테고리 전환 시 URL 쿼리 파라미터 동기화
  const handleShopTypeChange = (type: ShopItem['type']) => {
    setShopType(type);
    const newParams = new URLSearchParams(window.location.search);
    newParams.set('category', type);
    router.replace(`/shop?${newParams.toString()}`, { scroll: false });
  };

  useEffect(() => {
    if (!user?.id) {
      setItems([]);
      setOwned({});
      setPurchased({});
      return;
    }
    fetchItems();
    fetchOwned();
    fetchPurchased();
  }, [user?.id]);

  // 1. 마운트 시 최신 정보 1회 가져오기.
  // 무료 소환 리셋은 아래 nextFreeDrawAt 타이머로 정확히 갱신하므로 주기 폴링은 하지 않습니다.
  useEffect(() => {
    if (!user) return;

    refreshUserData();
  }, [user?.id]); // 유저가 변경될 때마다 갱신 주기 재설정

  // 2. 차기 무료 뽑기 리셋 시각(nextFreeDrawAt) 정각 감지 타이머
  useEffect(() => {
    if (!user || !user.nextFreeDrawAt) return;

    const nextTime = new Date(user.nextFreeDrawAt).getTime();
    const diffMs = nextTime - Date.now();

    // 리셋 시각이 미래의 시점인 경우 타이머 예약
    if (diffMs > 0) {
      // 틱 오차 보정을 위해 1초(1000ms) 정도 마진을 두어 실행
      const timeoutId = setTimeout(() => {
        refreshUserData();
      }, diffMs + 1000);

      return () => clearTimeout(timeoutId);
    }
  }, [user?.nextFreeDrawAt]);

  const fetchItems = async () => {
    lastShopRefreshAtRef.current = Date.now();
    try {
      const res = await apiFetch('/shop/items');
      if (res.ok) {
        const payload: unknown = await res.json();
        setItems(Array.isArray(payload) ? payload.filter((item): item is ShopItem => isShopCategory(item?.type)) : []);
      }
    } catch { /* noop */ }
  };
  const fetchOwned = async () => {
    try {
      const res = await apiFetch('/shop/inventory-counts');
      if (res.ok) {
        setOwned(await res.json());
      }
    } catch { /* noop */ }
  };

  const scheduleShopRefresh = (delayMs = 500, minGapMs = 2500) => {
    const elapsed = Date.now() - lastShopRefreshAtRef.current;
    const wait = elapsed >= minGapMs ? delayMs : Math.max(delayMs, minGapMs - elapsed);
    if (shopRefreshTimerRef.current !== null) {
      window.clearTimeout(shopRefreshTimerRef.current);
    }
    shopRefreshTimerRef.current = window.setTimeout(() => {
      shopRefreshTimerRef.current = null;
      fetchItems();
      if (user?.id) fetchPurchased();
    }, wait);
  };
  const fetchPurchased = async () => {
    try {
      const res = await apiFetch('/shop/purchases');
      if (res.ok) setPurchased(await res.json());
    } catch { /* noop */ }
  };

  // 코스메틱 상점의 한정판매 문구는 분 단위 표시라 1초 리렌더가 불필요합니다.
  useEffect(() => {
    if (!hasShopCountdown) return;
    setNowTs(Date.now());
    const timer = window.setInterval(() => setNowTs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [hasShopCountdown]);

  useEffect(() => {
    const handleShopUpdated = () => {
      if (document.visibilityState !== 'visible') return;
      scheduleShopRefresh(250, 1500);
    };
    const handleVisible = () => {
      if (document.visibilityState === 'visible') scheduleShopRefresh(200, 0);
    };

    window.addEventListener('chikapo:shop-updated', handleShopUpdated);
    document.addEventListener('visibilitychange', handleVisible);
    // API가 여러 프로세스로 실행되면 프로세스 로컬 SSE 이벤트를 놓칠 수 있으므로
    // EventSource 지원 여부와 무관하게 visible 상태에서 30초마다 카탈로그를 보정합니다.
    const fallbackMs = 30_000;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') scheduleShopRefresh(200, 0);
    }, fallbackMs);

    return () => {
      if (shopRefreshTimerRef.current !== null) {
        window.clearTimeout(shopRefreshTimerRef.current);
        shopRefreshTimerRef.current = null;
      }
      window.removeEventListener('chikapo:shop-updated', handleShopUpdated);
      document.removeEventListener('visibilitychange', handleVisible);
      window.clearInterval(timer);
    };
  }, [user?.id]);

  useEffect(() => {
    if (items.length === 0) return;
    const now = Date.now();
    const nextBoundaryMs = items.reduce<number | null>((nearest, item) => {
      const candidates = [
        parseAppDate(item.sale_start_at)?.getTime(),
        parseAppDate(item.sale_end_at)?.getTime()
      ].filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value > now);
      const next = candidates.length ? Math.min(...candidates) : null;
      if (next === null) return nearest;
      return nearest === null ? next : Math.min(nearest, next);
    }, null);
    if (nextBoundaryMs === null) return;

    const delayMs = Math.min(Math.max(0, nextBoundaryMs - now + 500), 2_147_483_647);
    const timer = window.setTimeout(() => {
      setNowTs(Date.now());
      scheduleShopRefresh(200, 0);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [items]);

  useEffect(() => {
    setCosmeticPage(1);
  }, [shopType, items, shopSearch, shopSort]);

  const isFreeDraw = user?.isFreeDrawEligible ?? false;
  const resetFreeTickets = user?.freeDrawTickets ?? 0;
  const bonusFreeTickets = user?.bonusFreeDrawTickets ?? 0;
  const totalFreeTickets = user?.freeDrawInterval === 0 ? Infinity : resetFreeTickets + bonusFreeTickets;

  const handleDraw = async (count: 1 | 10 = 1) => {
    if (!user) { toast('로그인이 필요합니다.', 'warning'); return; }
    const drawCost = user.drawCost ?? 10000;
    const availableTickets = user.freeDrawInterval === 0 ? Infinity : totalFreeTickets;
    const paidDraws = user.freeDrawInterval === 0 ? 0 : Math.max(0, count - (Number.isFinite(availableTickets) ? Number(availableTickets) : count));
    const requiredPoint = paidDraws * drawCost;
    if (user.point < requiredPoint) {
      toast(`포인트가 부족합니다. (${count === 10 ? '10연차' : '1회'} 필요 포인트: ${requiredPoint.toLocaleString()} P)`, 'warning');
      return;
    }

    // 낙관적 포인트 차감
    if (requiredPoint > 0) updatePoints(-requiredPoint);
    setIsDrawing(true);
    setDrawingCount(count);
    setDrawnCard(null);
    setDrawnCards([]);
    try {
      const res = await apiFetch(count === 10 ? '/cards/draw-many' : '/cards/draw', {
        method: 'POST',
        ...(count === 10 ? { body: JSON.stringify({ count: 10 }) } : {})
      });
      if (!res.ok) {
        const e = await res.json();
        throw new Error(e.message || '카드 뽑기 요청에 실패했습니다.');
      }
      const data = await res.json();
      setTimeout(() => {
        if (count === 10) {
          const nextDrawnCards = (data.cards || []).map((card: any) => ({
            ...card.streamer,
            card_id: card.id,
            card_serial_number: card.serial_number,
            is_free: card.is_free,
            free_draw_source: card.free_draw_source
          }));
          setDrawnCards(nextDrawnCards);
          if (nextDrawnCards[0]) {
            window.dispatchEvent(new CustomEvent('chikapo:gacha-result', {
              detail: { card: nextDrawnCards[0] }
            }));
          }
        } else {
          const nextDrawnCard = { ...data.card.streamer, free_draw_source: data.free_draw_source, is_free: data.is_free };
          setDrawnCard(nextDrawnCard);
          window.dispatchEvent(new CustomEvent('chikapo:gacha-result', {
            detail: { card: nextDrawnCard }
          }));
        }
        setIsDrawing(false);
        refreshUserData();
        // SSR 및 Turbopack의 CJS 모듈 바인딩 이슈 우회를 위해 동적 임포트 적용
        import('canvas-confetti').then((module) => {
          const confetti = module.default;
          const colors = ['#38bdf8', '#8b5cf6', '#22c55e', '#facc15', '#ffffff'];
          confetti({ particleCount: count === 10 ? 220 : 120, spread: count === 10 ? 96 : 78, startVelocity: 42, scalar: 1.05, origin: { x: 0.5, y: 0.56 }, colors });
          confetti({ particleCount: 55, angle: 62, spread: 58, startVelocity: 38, scalar: 0.85, origin: { x: 0.12, y: 0.72 }, colors });
          confetti({ particleCount: 55, angle: 118, spread: 58, startVelocity: 38, scalar: 0.85, origin: { x: 0.88, y: 0.72 }, colors });
        }).catch((err) => console.error('Confetti 로드 실패:', err));
      }, count === 10 ? 3200 : 2200);
    } catch (e: any) {
      // 실패 시 롤백
      if (requiredPoint > 0) updatePoints(requiredPoint);
      setIsDrawing(false);
      toast(e.message || '서버와의 통신 오류가 발생했습니다.', 'error');
    }
  };

  const handleBuy = async (item: ShopItem) => {
    if (!user) { toast('로그인이 필요합니다.', 'warning'); return; }
    if (buying !== null) return;
    const saleState = getShopSaleState(item, nowTs);
    if (saleState.notStarted) { toast('아직 판매가 시작되지 않은 한정 상품입니다.', 'warning'); return; }
    if (saleState.ended) { toast('판매 기간이 종료된 한정 상품입니다.', 'warning'); return; }
    if (saleState.totalSoldOut) { toast('준비된 한정 수량이 모두 판매되었습니다.', 'warning'); return; }
    const price = Math.max(0, Number(item.price) || 0);
    if (user.point < price) { toast('포인트가 부족합니다.', 'warning'); return; }

    // 낙관적 포인트 차감
    updatePoints(-price);
    setBuying(item.id);
    try {
      const res = await apiFetch('/shop/buy', { method: 'POST', body: JSON.stringify({ item_id: item.id }) });
      const data = await res.json();
      if (res.ok) {
        toast(`'${item.name}' 구매 완료!`, 'success');
        refreshUserData();
        fetchOwned();
        fetchPurchased();
        if (data?.catalogChanged) {
          scheduleShopRefresh(150, 0);
        }
      } else {
        // 실패 시 롤백
        updatePoints(price);
        toast(data.message || '구매 실패', 'error');
      }
    } catch {
      // 에러 시 롤백
      updatePoints(price);
      toast('서버와의 통신 오류가 발생했습니다.', 'error');
    } finally {
      setBuying(null);
    }
  };

  const filtered = items
    .filter((i) => i.type === shopType)
    .filter((item) => {
      const query = shopSearch.trim();
      if (!query) return true;
      return fuzzyScore(item.name || '', query) !== null || fuzzyScore(item.description || '', query) !== null
        || (item.type === 'sticker_pack' && parseStickerPack(item.style_json).some(sticker => fuzzyScore(sticker.name, query) !== null));
    })
    .sort((a, b) => {
      if (shopSort === 'price_asc') return a.price - b.price;
      if (shopSort === 'price_desc') return b.price - a.price;
      if (shopSort === 'name_asc') return a.name.localeCompare(b.name);
      const listedDiff = getShopListedTime(b) - getShopListedTime(a);
      return listedDiff || b.id - a.id;
    });
  const cosmeticTotal = filtered.length;
  const cosmeticTotalPages = Math.ceil(cosmeticTotal / 8);
  const paginatedCosmetics = filtered.slice((cosmeticPage - 1) * 8, cosmeticPage * 8);
  const previewPack = previewCosmetic?.type === 'sticker_pack' && items.find(item => item.id === previewCosmetic.id);

  const tenDrawPaidCount = user?.freeDrawInterval === 0
    ? 0
    : Math.max(0, 10 - (Number.isFinite(totalFreeTickets) ? Number(totalFreeTickets) : 10));
  const tenDrawPointCost = tenDrawPaidCount * (user?.drawCost ?? 10000);

  return (
    <div className="space-y-6 animate-in fade-in duration-300">
        <div className="space-y-8 animate-in fade-in duration-200">
          {/* 가챠 보드 (상점 최상단) */}
          <section data-tour="shop-gacha-board" className="cute-surface rounded-[2rem] p-6">
            <div className="flex flex-col md:flex-row items-center justify-between gap-6">
              <div className="space-y-2 text-center md:text-left">
                <h2 className="text-2xl font-black tracking-tight text-foreground md:text-3xl">스트리머 카드 뽑기</h2>
                <p className="text-xs text-muted-foreground max-w-md leading-relaxed">
                  {user?.freeDrawInterval === 0 ? (
                    <>쿨타임 없는 <strong className="text-primary font-bold">무제한 무료 소환</strong> 기회를 제공합니다.</>
                  ) : (
                    <>매 자정 기준 <strong className="text-primary font-bold">{user?.freeDrawInterval ?? 24}시간마다</strong> 무료 소환 기회가 1회 충전되며 <strong className="text-primary font-bold">최대 {user?.freeDrawMaxStack ?? 1}회</strong>까지 중첩됩니다.</>
                  )}
                  <br />무료 기회 소진 이후 1회 소환 비용은 <strong className="text-foreground font-bold">{(user?.drawCost ?? 10000).toLocaleString()} 포인트</strong>입니다.
                  <br />등록된 스트리머가 각각 같은 확률로 나옵니다.
                </p>
                {user && user.freeDrawInterval !== 0 && (
                  <div className="mt-3 flex flex-wrap justify-center gap-2 md:justify-start">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/10 px-3 py-1 text-[11px] font-black text-primary">
                      <Sparkles className="h-3.5 w-3.5" /> 충전 기회 {resetFreeTickets}/{user.freeDrawMaxStack ?? 1}
                    </span>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-violet-400/25 bg-violet-400/10 px-3 py-1 text-[11px] font-black text-violet-500 dark:text-violet-200">
                      <Ticket className="h-3.5 w-3.5" /> 추가 무료 뽑기권 {bonusFreeTickets}장
                    </span>
                  </div>
                )}
                {user && <p className="text-xs font-semibold text-muted-foreground">{fragmentBalanceText(user.ticketFragments)}</p>}
              </div>
              <div className="flex w-full flex-col items-center gap-2 sm:w-auto">
                <button
                  data-tour="shop-gacha-button"
                  onClick={() => handleDraw(1)}
                  disabled={isDrawing}
                  className="cute-wiggle-hover group relative flex h-28 w-full cursor-pointer flex-col items-center justify-center gap-2 overflow-hidden rounded-[1.75rem] bg-gradient-to-br from-sky-400 via-emerald-500 to-teal-500 font-bold text-primary-foreground shadow-md shadow-emerald-500/15 transition-all hover:scale-105 active:scale-95 disabled:pointer-events-none sm:w-44 dark:from-primary dark:via-emerald-500 dark:to-teal-600 dark:shadow-lg dark:shadow-primary/20"
                >
                  <Sparkles className="h-8 w-8 animate-pulse text-white" />
                  <div className="text-center">
                    <span className="text-sm tracking-wide text-white/90">스트리머 소환</span>
                    {user?.freeDrawInterval === 0 ? (
                      <p className="text-[10px] text-yellow-300 font-black flex items-center justify-center gap-1">✨ 무제한 무료</p>
                    ) : isFreeDraw ? (
                      <p className="text-[10px] text-yellow-300 font-black flex items-center justify-center gap-1">✨ 무료 티켓 {Number.isFinite(totalFreeTickets) ? totalFreeTickets : '∞'}장</p>
                    ) : (
                      <p className="cute-number-font flex items-center justify-center gap-1 text-[10px] text-emerald-100"><Coins className="h-3 w-3" /> {(user?.drawCost ?? 10000).toLocaleString()} P</p>
                    )}
                  </div>
                </button>
                <button
                  onClick={() => handleDraw(10)}
                  disabled={isDrawing}
                  className="cute-wiggle-hover group relative flex w-full cursor-pointer items-center justify-center gap-2 overflow-hidden rounded-2xl border border-violet-300/40 bg-gradient-to-r from-violet-500 via-fuchsia-500 to-sky-500 px-4 py-3 text-xs font-black text-white shadow-md shadow-violet-500/15 transition hover:scale-[1.03] active:scale-95 disabled:pointer-events-none disabled:opacity-60 sm:w-44"
                >
                  <span className="absolute inset-0 bg-white/0 transition group-hover:bg-white/10" />
                  <Sparkles className="relative h-4 w-4" />
                  <span className="relative">10연차 소환</span>
                  <span className="relative rounded-full bg-white/18 px-1.5 py-0.5 text-[9px]">
                    {user?.freeDrawInterval === 0
                      ? '무료'
                      : Number.isFinite(totalFreeTickets) && totalFreeTickets >= 10
                        ? '티켓 10장'
                        : `${tenDrawPointCost.toLocaleString()}P`}
                  </span>
                </button>
              </div>
            </div>

            {(isDrawing || drawnCard || drawnCards.length > 0) && (
              <div className="mt-8 flex flex-col items-center justify-center border-t border-border/50 pt-8 animate-in fade-in duration-200">
                <AnimatePresence mode="wait">
                  {isDrawing ? (
                    <motion.div
                      key="drawing"
                      initial={{ opacity: 0, y: 18, scale: 0.96 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -18, scale: 1.04, filter: 'blur(8px)' }}
                      transition={{ duration: 0.32, ease: 'easeOut' }}
                      className="gacha-stage flex flex-col items-center gap-4 py-12"
                    >
                      <div className="gacha-portal">
                        <div className="gacha-burst" />
                        <div className="gacha-orbit" />
                        <div className="gacha-orbit gacha-orbit-two" />
                        {GACHA_PARTICLES.map((p) => (
                          <span
                            key={p.id}
                            className="gacha-particle"
                            style={{
                              '--x': `${p.x}px`,
                              '--y': `${p.y}px`,
                              '--x2': `${p.x2}px`,
                              '--y2': `${p.y2}px`,
                              '--size': `${p.size}px`,
                              '--delay': `${p.delay}s`,
                              '--duration': `${p.duration}s`
                            } as React.CSSProperties}
                          />
                        ))}
                        <motion.div
                          className="gacha-pack"
                          animate={{
                            y: [0, -16, 6, -9, 0],
                            rotate: [-4, 6, -8, 4, -4],
                            scale: [1, 1.08, 0.98, 1.06, 1]
                          }}
                          transition={{ duration: 1.24, repeat: Infinity, ease: 'easeInOut' }}
                        >
                          <div className="gacha-pack-top" />
                          <Sparkles className="h-9 w-9 text-white drop-shadow-lg" />
                          <span>치카포 Lite</span>
                        </motion.div>
                      </div>
                      <motion.p
                        className="text-xs font-black text-primary"
                        animate={{ opacity: [0.58, 1, 0.58] }}
                        transition={{ duration: 1.05, repeat: Infinity }}
                      >
                        {drawingCount === 10 ? '10개의 카드팩을 동시에 개봉하는 중...' : '카드팩 에너지를 모으는 중...'}
                      </motion.p>
                    </motion.div>
                  ) : drawnCards.length > 0 ? (
                    <motion.div
                      key="multi-result"
                      initial={{ opacity: 0, y: 24, scale: 0.96 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.96 }}
                      transition={{ duration: 0.36, ease: [0.16, 1, 0.3, 1] }}
                      className="w-full"
                    >
                      <div className="mb-4 text-center">
                        <span className="inline-flex rounded-full border border-violet-300/35 bg-violet-500/10 px-3 py-1 text-xs font-black text-violet-600 shadow-sm dark:text-violet-200">
                          10연차 소환 완료! 보관함에서 모두 확인할 수 있어요
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5">
                        {drawnCards.map((card, index) => (
                          <motion.div
                            key={`${card.channel_id}-${card.card_id || index}`}
                            initial={{ opacity: 0, y: 18, rotateY: -18 }}
                            animate={{ opacity: 1, y: 0, rotateY: 0 }}
                            transition={{ delay: index * 0.045, duration: 0.28 }}
                            className="relative flex aspect-[5/7] min-h-44 flex-col justify-between overflow-hidden rounded-2xl border border-border/80 bg-card p-2.5 shadow-md"
                            style={{ transformStyle: 'preserve-3d' }}
                          >
                            <img src={card.custom_image_url || card.logo_url} alt={card.name} className="absolute inset-0 h-full w-full object-cover opacity-80" />
                            <div className="absolute inset-0 bg-gradient-to-t from-black via-black/35 to-black/15" />
                            <div className="relative z-10 flex justify-between">
                              <span className="rounded bg-black/45 px-1.5 py-0.5 text-[8px] font-black text-white/85">#{index + 1}</span>
                              {card.is_free && <span className="rounded bg-yellow-300 px-1.5 py-0.5 text-[8px] font-black text-yellow-950">FREE</span>}
                            </div>
                            <div className="relative z-10 mt-auto text-white">
                              <h4 className="truncate text-xs font-black drop-shadow-md">{card.name}</h4>
                            </div>
                          </motion.div>
                        ))}
                      </div>
                      <button onClick={() => setDrawnCards([])} className="mx-auto mt-4 block rounded-lg bg-secondary px-4 py-1.5 text-xs font-bold text-muted-foreground hover:bg-secondary/80">닫기</button>
                    </motion.div>
                  ) : drawnCard ? (
                    <motion.div
                      key="result"
                      initial={{ opacity: 0, y: 24, scale: 0.92 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.96 }}
                      transition={{ duration: 0.36, ease: [0.16, 1, 0.3, 1] }}
                      className="gacha-result-wrap flex flex-col items-center"
                    >
                      <motion.span
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.18 }}
                        className="mb-3 rounded-full border border-primary/20 bg-primary/10 px-3 py-1 text-xs font-black text-primary shadow-sm"
                      >
                        {drawnCard.is_free ? '무료 소환 성공!' : '소환 성공!'} 보관함에서 확인할 수 있어요
                      </motion.span>
                    <motion.div
                      data-tour="shop-gacha-result-card"
                      className="gacha-result-card relative flex h-80 w-52 flex-col justify-between overflow-hidden rounded-[1.75rem] border border-border/80 bg-card p-4 shadow-xl"
                      initial={{ rotateY: -28, rotateX: 12, scale: 0.82, y: 24 }}
                      animate={{ rotateY: 0, rotateX: 0, scale: 1, y: 0 }}
                      whileHover={{ rotateY: 5, rotateX: -4, y: -6, scale: 1.02 }}
                      transition={{ duration: 0.62, ease: [0.16, 1, 0.3, 1] }}
                      style={{ transformStyle: 'preserve-3d' }}
                    >
                      <div className="absolute inset-0 z-0">
                        <img src={drawnCard.custom_image_url || drawnCard.logo_url} alt={drawnCard.name} className="h-full w-full object-cover opacity-80" />
                        <div className="absolute inset-0 bg-gradient-to-t from-black via-black/30 to-black/20 z-10"></div>
                      </div>
                      <div className="relative z-20 flex items-center justify-between w-full">
                        {isStreamerLive(drawnCard) ? (
                          <span className="rounded bg-red-600 px-1.5 py-0.5 text-[8px] font-bold text-white">LIVE</span>
                        ) : (
                          <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[8px] font-bold text-zinc-400">OFFLINE</span>
                        )}
                        <span className="rounded bg-black/50 px-2 py-0.5 text-[9px] font-black text-white/90">No.{String(drawnCard.serial_number || 1).padStart(4, '0')}</span>
                      </div>
                      <div className="relative z-20 space-y-1.5 text-white mt-auto">
                        <h3 className="text-base font-black tracking-tight text-white drop-shadow-md">{drawnCard.name}</h3>
                        <p className="text-[9.5px] text-zinc-300 drop-shadow-md">{Number(drawnCard.follower_count || 0).toLocaleString('ko-KR')} 팔로워</p>
                      </div>
                    </motion.div>
                    <button onClick={() => setDrawnCard(null)} className="mt-4 rounded-lg bg-secondary px-4 py-1.5 text-xs font-bold hover:bg-secondary/80 text-muted-foreground">닫기</button>
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>
            )}
          </section>

          {/* 상점 */}
          <section id="cosmetics" data-tour="shop-cosmetics" className="cute-surface scroll-mt-20 rounded-[2rem] p-4 space-y-5 sm:p-6">
            <div className="flex items-center justify-between">
              <h2 className="cute-outline-soft flex items-center gap-2 text-2xl font-black"><Store className="h-5.5 w-5.5 text-primary" /> 코스메틱 상점</h2>
              {user && <span className="cute-number-font flex items-center gap-1 text-xs font-bold text-primary"><Coins className="h-3.5 w-3.5" /> {user.point.toLocaleString()} P</span>}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {shopType === 'sticker_pack' ? '한 팩에 종류별로 한 장씩 들어 있어요. 같은 팩을 더 구매하면 여러 카드에 붙일 수 있어요.'
                : '테두리, 이름 이펙트, 스티커 팩을 구매해 보관함에서 카드를 꾸며 보세요.'}
            </p>

            {/* 종류 탭 (아이콘 추가로 시각적 조화성 증대) */}
            <div data-tour="shop-cosmetic-tools" className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex w-full flex-wrap rounded-lg border border-border/40 bg-secondary p-1 sm:w-fit">
                {([
                  ['border', '테두리', Layers],
                  ['name_effect', '이름 이펙트', Sparkles],
                  ['sticker_pack', '스티커 팩', Sticker]
                ] as const).map(([t, label, Icon]) => (
                  <button
                    key={t}
                    onClick={() => handleShopTypeChange(t)}
                    aria-pressed={shopType === t}
                    className={`cute-wiggle-hover flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 py-2 text-xs font-bold transition-all duration-150 sm:px-3.5 ${shopType === t
                        ? 'bg-card text-foreground shadow-sm font-extrabold'
                        : 'text-muted-foreground hover:text-foreground'
                      }`}
                  >
                    <Icon className="hidden h-3.5 w-3.5 min-[380px]:block" />
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <div className="relative">
                  <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                  <input
                    value={shopSearch}
                    onChange={(event) => setShopSearch(event.target.value)}
                    placeholder="상품 검색"
                    className="w-full rounded-2xl border border-border bg-secondary/45 py-2 pl-9 pr-3 text-xs font-bold focus:border-primary focus:outline-none sm:w-52"
                  />
                </div>
                <select
                  value={shopSort}
                  onChange={(event) => setShopSort(event.target.value as typeof shopSort)}
                  className="rounded-2xl border border-border bg-secondary/45 px-3 py-2 text-xs font-bold text-foreground focus:border-primary focus:outline-none"
                >
                  <option value="latest">최신 등록순</option>
                  <option value="price_asc">낮은 가격순</option>
                  <option value="price_desc">높은 가격순</option>
                  <option value="name_asc">이름순</option>
                </select>
              </div>
            </div>

            {paginatedCosmetics.length === 0 ? (
              <p className="text-center text-xs text-muted-foreground py-10">{shopSearch.trim() ? '검색 결과가 없습니다.'
                : shopType === 'sticker_pack' ? '판매 중인 스티커 팩이 없습니다.'
                : shopType === 'border' ? '판매 중인 테두리가 없습니다.' : '판매 중인 이름 이펙트가 없습니다.'}</p>
            ) : (
              <div className="space-y-6">
                <div className="grid grid-cols-2 items-stretch gap-3 sm:grid-cols-3 lg:grid-cols-4">
                  {paginatedCosmetics.map((item) => {
                    const isPack = item.type === 'sticker_pack';
                    const limited = item.purchase_limit > 0;
                    const bought = purchased[item.id] || 0;
                    const soldOut = limited && bought >= item.purchase_limit;
                    const saleState = getShopSaleState(item, nowTs);
                    const saleBlocked = saleState.notStarted || saleState.ended || saleState.totalSoldOut;
                    const stockLeft = Math.max(0, saleState.total - saleState.sold);
                    const stockPercent = saleState.total > 0
                      ? Math.max(0, Math.min(100, (stockLeft / saleState.total) * 100))
                      : 100;
                    return (
                      <div
                        key={item.id}
                        className={`shop-cosmetic-card cute-card-pop relative grid min-h-[17.25rem] rounded-[1.25rem] border p-3 text-center transition hover:border-primary/40 ${isPack ? 'grid-rows-[8.5rem_minmax(3.25rem,auto)_1fr_auto]' : 'grid-rows-[5.5rem_minmax(3.25rem,auto)_1fr_auto]'} ${saleState.isLimited
                          ? 'border-amber-300/55 bg-gradient-to-b from-amber-100/45 via-secondary/25 to-card shadow-[0_14px_35px_rgba(245,158,11,0.12)] dark:border-amber-300/20 dark:from-amber-400/10 dark:via-secondary/20 dark:to-card'
                          : 'border-border bg-secondary/25 hover:bg-secondary/35'
                        }`}
                      >
                        {/* 미리보기 */}
                        <button type="button" aria-label={`${item.name} 미리보기`}
                          onClick={() => setPreviewCosmetic(item)}
                          className="absolute inset-0 z-10 cursor-pointer rounded-[inherit] focus-visible:ring-2 focus-visible:ring-primary" />
                        <div className="relative flex min-w-0 items-center justify-center">
                          {saleState.isLimited && (
                            <span className="pointer-events-none absolute left-0 top-0 z-10 inline-flex items-center gap-1 rounded-full border border-amber-300/60 bg-amber-300/20 px-2 py-0.5 text-[8px] font-black text-amber-700 shadow-sm dark:border-amber-200/20 dark:bg-amber-300/15 dark:text-amber-200">
                              <BadgePercent className="h-2.5 w-2.5" /> 한정
                            </span>
                          )}
                          {isPack ? (
                            <PackThumbnail stickers={parseStickerPack(item.style_json)} />
                          ) : item.type === 'border' ? (
                            <div className="cosmetic-list-preview relative h-[5.2rem] w-[3.25rem] overflow-visible">
                              <div
                                className="pointer-events-none absolute left-0 top-0"
                                style={{
                                  width: '224px',
                                  height: '358.4px',
                                  transform: 'scale(calc(52 / 224))',
                                  transformOrigin: 'top left'
                                }}
                              >
                                <CardPreview border={item} className="cosmetic-list-preview" />
                              </div>
                            </div>
                          ) : (
                            <div className="cosmetic-list-preview flex h-[5.2rem] w-full min-w-0 items-center justify-center px-2">
                              <CosmeticName
                                effect={item}
                                className="block max-w-full text-center text-base font-black leading-tight [overflow-wrap:anywhere] sm:text-lg"
                              >
                                {item.name}
                              </CosmeticName>
                            </div>
                          )}
                        </div>
                        <div className="flex min-h-[3.25rem] flex-col items-center justify-start px-0.5 pt-1.5">
                          <p className="w-full truncate text-xs font-bold leading-5">{item.name}</p>
                          <p className="mt-0.5 line-clamp-2 min-h-[2rem] text-[9px] leading-4 text-muted-foreground">
                            {item.description || ''}
                          </p>
                        </div>
                        <div className="flex flex-col items-center justify-end gap-1.5 pb-1.5">
                          {saleState.isLimited && (
                            <div className="w-full rounded-xl border border-amber-300/45 bg-amber-50/70 px-2 py-1 text-left dark:border-amber-300/15 dark:bg-amber-300/10">
                              <div className="flex items-center justify-between gap-2 text-[9px] font-black">
                                <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-200">
                                  <Hourglass className="h-3 w-3" />
                                  {saleState.notStarted
                                    ? `${formatSaleLeft(saleState.leftMs)} 후 시작`
                                    : saleState.ended
                                      ? '판매 종료'
                                      : saleState.leftMs
                                        ? `${formatSaleLeft(saleState.leftMs)} 남음`
                                        : '기간 한정'}
                                </span>
                                {saleState.total > 0 && (
                                  <span className={saleState.totalSoldOut ? 'text-rose-500' : 'text-amber-700 dark:text-amber-200'}>
                                    {stockLeft}/{saleState.total}
                                  </span>
                                )}
                              </div>
                              {saleState.total > 0 && (
                                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-amber-200/60 dark:bg-amber-950/60">
                                  <div
                                    className={`h-full rounded-full ${stockPercent <= 20 ? 'bg-rose-500' : 'bg-gradient-to-r from-amber-400 to-emerald-400'}`}
                                    style={{ width: `${stockPercent}%` }}
                                  />
                                </div>
                              )}
                            </div>
                          )}
                          <div className="cute-number-font flex h-5 items-center justify-center gap-1 text-[11px] font-black text-primary"><Coins className="h-3.5 w-3.5" /> {item.price.toLocaleString()}</div>
                          <div className="flex h-4 items-center justify-center gap-2">
                            {owned[item.id] ? (
                              <span className="text-[9px] font-bold text-emerald-500">보유 {owned[item.id]}{isPack ? '팩' : '개'}</span>
                            ) : null}
                            {limited && (
                              <span className={`text-[9px] font-bold ${soldOut ? 'text-rose-500' : 'text-muted-foreground'}`}>구매 {bought}/{item.purchase_limit}</span>
                            )}
                          </div>
                        </div>
                        <button
                          onClick={() => void handleBuy(item)}
                          disabled={buying !== null || soldOut || saleBlocked}
                          className="cute-wiggle-hover relative z-20 flex h-8 w-full items-center justify-center gap-1 rounded-xl bg-primary text-[11px] font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                        >
                          <ShoppingBag className="h-3.5 w-3.5" /> {getPurchaseLabel(saleState, soldOut, buying === item.id)}
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* 코스메틱 페이지네이션 바 */}
                {cosmeticTotalPages > 1 && (
                  <div className="flex items-center justify-center gap-2 mt-4 pt-2">
                    <button
                      onClick={() => setCosmeticPage(p => Math.max(1, p - 1))}
                      disabled={cosmeticPage === 1}
                      className="rounded-lg border border-border bg-card p-1.5 hover:bg-secondary/40 disabled:opacity-30 disabled:pointer-events-none transition"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    {Array.from({ length: cosmeticTotalPages }).map((_, i) => {
                      const p = i + 1;
                      return (
                        <button
                          key={p}
                          onClick={() => setCosmeticPage(p)}
                          className={`px-3 py-1 rounded-lg text-xs font-bold transition ${cosmeticPage === p ? 'bg-primary text-primary-foreground' : 'bg-card border border-border text-foreground hover:bg-secondary/40'}`}
                        >
                          {p}
                        </button>
                      );
                    })}
                    <button
                      onClick={() => setCosmeticPage(p => Math.min(cosmeticTotalPages, p + 1))}
                      disabled={cosmeticPage === cosmeticTotalPages}
                      className="rounded-lg border border-border bg-card p-1.5 hover:bg-secondary/40 disabled:opacity-30 disabled:pointer-events-none transition"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </div>
            )}

            <button onClick={() => setActiveTab('inventory')} className="w-full rounded-2xl bg-secondary py-2.5 text-xs font-bold text-muted-foreground transition hover:bg-secondary/80">
              {shopType === 'sticker_pack' ? '보관함에서 스티커 붙이기 →' : '보관함으로 이동하여 카드에 장착하기 →'}
            </button>
          </section>
        </div>
      {previewPack && (() => {
        const sale = getShopSaleState(previewPack, nowTs);
        const soldOut = previewPack.purchase_limit > 0 && (purchased[previewPack.id] || 0) >= previewPack.purchase_limit;
        return <StickerPackDialog item={previewPack} owned={owned[previewPack.id] || 0}
          onClose={() => setPreviewCosmetic(null)}
          onBuy={() => { setPreviewCosmetic(null); void handleBuy(previewPack); }}
          disabled={buying !== null || sale.notStarted || sale.ended || sale.totalSoldOut || soldOut}
          buyLabel={getPurchaseLabel(sale, soldOut, buying === previewPack.id)} />;
      })()}
      {previewCosmetic && previewCosmetic.type !== 'sticker_pack' && (
        <div
          className="modal-backdrop modal-backdrop-center z-[90] bg-black/70 backdrop-blur-sm animate-in fade-in duration-150"
          onClick={() => setPreviewCosmetic(null)}
        >
          <div
            className="relative animate-in zoom-in-95 duration-200"
            onClick={(event) => event.stopPropagation()}
          >
            <div
              style={{
                width: '224px',
                height: '358.4px',
                transform: 'scale(min(calc(82vh / 358.4px), calc(92vw / 224px)))',
                transformOrigin: 'center'
              }}
            >
              <CardPreview
                border={previewCosmetic.type === 'border' ? previewCosmetic : null}
                nameEffect={previewCosmetic.type === 'name_effect' ? previewCosmetic : null}
                withComet
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
