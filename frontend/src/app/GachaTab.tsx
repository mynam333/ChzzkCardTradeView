'use client';

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from './AppContext';
import {
  Search,
  Check,
  X,
  Layers,
  Star,
  EyeOff,
  Lock
} from 'lucide-react';
import { apiFetch, isAuthed } from '@/lib/api';
import { borderStyle, borderClass, hasCustomCardImage, cardImage } from '@/lib/cosmetics';
import { CosmeticFrame } from './CosmeticFrame';
import { CosmeticName } from './CosmeticName';
import { ReportCardModal } from './ReportCardModal';
import { BlindableCardImage } from './BlindableCardImage';
import { StickerLayer } from './StickerArt';
import { StickerEditor } from './StickerEditor';
import type { PlacedSticker } from '@/lib/stickers';
import { buildInventoryModel, filterAndSortInventoryGroups, hasEquippedInventoryCosmetic, getSelectableKeys, type InventorySort } from '@/lib/inventoryModel';
import { expandInventoryCards, loadJsonWithDeadline, normalizeInventoryCardIds } from '@/lib/inventoryLoad';
import { CardSaleDialog, type SaleGroup } from './CardSaleDialog';
import { cardSaleText, fragmentBalanceText } from '@/lib/ticketFragments';
import {
  hasNewlyLiveOwnedStreamer,
  hasOwnedLiveStreamer,
  useStreamerLiveStatuses
} from '@/lib/streamerLiveStatus';

interface Streamer {
  channel_id: string;
  name: string;
  logo_url: string;
  custom_image_url: string | null;
  custom_images?: (string | null)[] | null; // 0~5성별 커스텀 카드 이미지
  follower_count: number;
  is_active?: boolean;
  serial_number?: number; // 스트리머 카드 고유 시리얼(전 카피 공통, 1~9999)
}

interface CosmeticRef { id: number; style_json?: string | null; font_url?: string | null; font_family?: string | null; }
const EMPTY_STICKERS: PlacedSticker[] = [];
interface UserCard {
  stickers?: PlacedSticker[];
  id: number;
  channel_id: string;
  serial_number: number;
  star?: number;
  border?: CosmeticRef | null;
  name_effect?: CosmeticRef | null;
  is_hidden?: boolean;
  is_locked?: boolean;
  favorite_order?: number | null;
  favorite_at?: string | null;
  acquired_at: string;
  streamer?: Streamer;
}

interface FuseMaterial {
  star: number;
  count: number;
}

interface FuseModalState {
  card: UserCard;
  streamer: Streamer;
  star: number;
}

const cardKey = (channelId: string, star: number) => `${channelId}#${star}`;
const singleCardKey = (cardId: number) => `card:${cardId}`;
const FUSE_STARS = [0, 1, 2, 3, 4] as const;
const fuseMaterialGain = (star: number) => star + 1;
const calculateFuseResultStar = (baseStar: number, materials: FuseMaterial[]) =>
  baseStar + materials.reduce((sum, material) => sum + (fuseMaterialGain(material.star) * material.count), 0);

const CONTEXT_MENU_MARGIN = 8;
const CONTEXT_MENU_FALLBACK_SIZE = { width: 208, height: 320 };
const INVENTORY_PAGE_SIZE = 60;

const InventoryPagination = ({ page, pages, total, onChange }: {
  page: number; pages: number; total: number; onChange: (page: number) => void;
}) => pages > 1 ? (
  <nav aria-label="보관함 페이지" className="flex flex-wrap items-center justify-center gap-2 py-2 text-xs">
    <span className="text-muted-foreground">{total.toLocaleString()}묶음 · 페이지당 {INVENTORY_PAGE_SIZE}묶음</span>
    <button type="button" disabled={page <= 1} onClick={() => onChange(page - 1)} className="rounded-lg bg-secondary px-3 py-2 font-bold disabled:opacity-40">이전</button>
    <select aria-label="보관함 페이지 선택" value={page} onChange={event => onChange(Number(event.target.value))} className="rounded-lg border border-border bg-card px-2 py-2">
      {Array.from({ length: pages }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1} / {pages}</option>)}
    </select>
    <button type="button" disabled={page >= pages} onClick={() => onChange(page + 1)} className="rounded-lg bg-secondary px-3 py-2 font-bold disabled:opacity-40">다음</button>
  </nav>
) : null;

const clampContextMenuPosition = (x: number, y: number, width = CONTEXT_MENU_FALLBACK_SIZE.width, height = CONTEXT_MENU_FALLBACK_SIZE.height) => {
  if (typeof window === 'undefined') return { x, y };

  const viewport = window.visualViewport;
  const viewportLeft = viewport?.offsetLeft ?? 0;
  const viewportTop = viewport?.offsetTop ?? 0;
  const viewportWidth = viewport?.width ?? window.innerWidth;
  const viewportHeight = viewport?.height ?? window.innerHeight;
  const minX = viewportLeft + CONTEXT_MENU_MARGIN;
  const minY = viewportTop + CONTEXT_MENU_MARGIN;
  const maxX = viewportLeft + viewportWidth - width - CONTEXT_MENU_MARGIN;
  const maxY = viewportTop + viewportHeight - height - CONTEXT_MENU_MARGIN;

  return {
    x: Math.round(Math.min(Math.max(x, minX), Math.max(minX, maxX))),
    y: Math.round(Math.min(Math.max(y, minY), Math.max(minY, maxY))),
  };
};

const sameStreamerProfile = (current: Streamer | null | undefined, fresh: Streamer) => {
  if (!current) return false;
  return Object.entries(fresh).every(([key, value]) => {
    const previous = current[key as keyof Streamer];
    return Array.isArray(value)
      ? Array.isArray(previous) && value.length === previous.length && value.every((item, index) => item === previous[index])
      : previous === value;
  });
};


export const GachaTab: React.FC = () => {
  const { user, refreshUserData, toast, blindImage, unblindImage, isImageBlinded } = useApp();
  const { statuses: liveStatuses, isStreamerLive } = useStreamerLiveStatuses(Boolean(user));
  const userId = user?.id;
  const broadcastModeStorageKey = `chikapo_inventory_broadcast_mode:${user?.id || 'guest'}`;
  const broadcastModeLoadedKeyRef = React.useRef<string | null>(null);
  const skipNextBroadcastModeSaveRef = React.useRef(false);
  const [inventory, setInventory] = useState<UserCard[]>([]);
  const previousLiveStatusesRef = React.useRef<Readonly<Record<string, boolean>> | null>(null);
  const [broadcastMode, setBroadcastMode] = useState(false);
  // 코스메틱 장착
  const [myCosmetics, setMyCosmetics] = useState<any[]>([]);
  const [myCosmeticsLoading, setMyCosmeticsLoading] = useState(false);
  const [myCosmeticsError, setMyCosmeticsError] = useState(false);
  const [equipCard, setEquipCard] = useState<UserCard | null>(null);

  // 이미지 신고 모달 (세부 상태는 ReportCardModal 컴포넌트가 자체 관리)
  const [reportCard, setReportCard] = useState<UserCard | null>(null);
  const [loading, setLoading] = useState(true);
  const [inventoryLoadError, setInventoryLoadError] = useState<string | null>(null);
  const inventoryLoadRequestRef = React.useRef(0);
  const inventoryLoadControllerRef = React.useRef<AbortController | null>(null);
  const inventoryUserIdRef = React.useRef(userId);
  const inventoryOwnerRef = React.useRef<string | undefined>(undefined);
  inventoryUserIdRef.current = userId;
  const [searchQuery, setSearchQuery] = useState('');

  // 카드 확대(상세) 모달 — 테두리/이름 효과가 적용된 카드를 크게 표시
  const [zoomCard, setZoomCard] = useState<UserCard | null>(null);
  const [fuseModal, setFuseModal] = useState<FuseModalState | null>(null);
  const [fuseMaterials, setFuseMaterials] = useState<Record<number, number>>({});
  const [fuseBusy, setFuseBusy] = useState(false);

  const inventoryModel = React.useMemo(() => buildInventoryModel(inventory), [inventory]);
  // 알림 피드백: 전역 토스트로 통일 (title은 메시지 앞에 간단히 덧붙임)
  const showAlert = (title: string, message: string, type: 'success' | 'error' | 'warning' | 'info' = 'info') => {
    toast(title ? `${title} · ${message}` : message, type);
  };
  const availabilityReady = !loading && !inventoryLoadError;
  const requireAvailabilityReady = () => {
    if (!availabilityReady) toast('보유 카드 목록을 확인한 뒤 다시 시도해 주세요.');
    return availabilityReady;
  };

  // 카드 정렬 및 필터링 상태 추가
  const [sortBy, setSortBy] = useState<InventorySort>('acquired-desc');
  const [liveFilter, setLiveFilter] = useState<'all' | 'live' | 'offline'>('all');
  const [inventoryPage, setInventoryPage] = useState(1);
  const inventoryGridRef = React.useRef<HTMLDivElement | null>(null);

  // 우클릭 컨텍스트 메뉴 상태
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    open: boolean;
    channel_id: string;
    star: number;
    card: UserCard | null;
  }>({ x: 0, y: 0, open: false, channel_id: '', star: 0, card: null });
  const contextMenuRef = React.useRef<HTMLDivElement | null>(null);
  const [bulkContextMenu, setBulkContextMenu] = useState<{
    x: number;
    y: number;
    open: boolean;
    keys: string[];
  }>({ x: 0, y: 0, open: false, keys: [] });
  const bulkContextMenuRef = React.useRef<HTMLDivElement | null>(null);

  // 카드 선택 모드 및 선택된 채널+별 키 목록
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedCardKeys, setSelectedCardKeys] = useState<string[]>([]);
  const selectedCardKeySet = React.useMemo(() => new Set(selectedCardKeys), [selectedCardKeys]);
  const [bulkSettingsProgress, setBulkSettingsProgress] = useState<{ completed: number; total: number } | null>(null);
  const bulkSettingsBusyRef = React.useRef(false);

  const [saleGroups, setSaleGroups] = useState<SaleGroup[] | null>(null);
  const [saleReceipt, setSaleReceipt] = useState('');

  // 모바일 롱프레스 타이머 레프
  const longPressTimer = React.useRef<any>(null);
  const longPressStartPoint = React.useRef<{ x: number; y: number; scrollX: number; scrollY: number } | null>(null);
  // 롱프레스로 메뉴가 떠서 직후의 클릭(확대 모달)을 무시해야 하는지 여부
  const longPressFired = React.useRef<boolean>(false);
  const LONG_PRESS_CANCEL_DISTANCE = 12;

  const cancelLongPress = () => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
    longPressStartPoint.current = null;
  };

  const inventoryCardImage = (streamer?: Streamer | null, star: number = 0) => {
    const displayStar = broadcastMode ? 0 : star;
    return cardImage(streamer, displayStar);
  };

  const applyFreshInventory = React.useCallback((cards: UserCard[]) => {
    setInventory(cards);
  }, []);

  const applyFreshStreamerProfiles = React.useCallback((profiles: Streamer[]) => {
    const profilesByChannel = new Map(profiles.map((profile) => [profile.channel_id, profile]));
    if (profilesByChannel.size === 0) return;

    setInventory((current) => {
      let changed = false;
      const next = current.map((card) => {
        const fresh = profilesByChannel.get(card.channel_id);
        if (!fresh || sameStreamerProfile(card.streamer, fresh)) return card;
        changed = true;
        return { ...card, streamer: { ...(card.streamer || {} as Streamer), ...fresh } };
      });
      return changed ? next : current;
    });
  }, []);

  const refreshStreamerCardProfiles = React.useCallback(async () => {
    try {
      const response = await apiFetch('/users/me/cards/profiles', {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' }
      });
      if (!response.ok) return;
      const profiles = await response.json();
      if (Array.isArray(profiles)) applyFreshStreamerProfiles(profiles);
    } catch (error) {
      console.error('스트리머 카드 프로필 갱신 실패:', error);
    }
  }, [applyFreshStreamerProfiles]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const saved = window.localStorage.getItem(broadcastModeStorageKey);
    skipNextBroadcastModeSaveRef.current = true;
    setBroadcastMode(saved === 'true');
    broadcastModeLoadedKeyRef.current = broadcastModeStorageKey;
  }, [broadcastModeStorageKey]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (broadcastModeLoadedKeyRef.current !== broadcastModeStorageKey) return;
    if (skipNextBroadcastModeSaveRef.current) {
      skipNextBroadcastModeSaveRef.current = false;
      return;
    }
    window.localStorage.setItem(broadcastModeStorageKey, broadcastMode ? 'true' : 'false');
  }, [broadcastMode, broadcastModeStorageKey]);

  // 전역 클릭 시 컨텍스트 메뉴 닫기
  useEffect(() => {
    const handleGlobalClick = () => {
      // 롱프레스 직후 발생하는 클릭은 메뉴를 닫지 않고 1회 소비 (모바일에서 메뉴가 즉시 닫히는 것 방지)
      if (longPressFired.current) {
        longPressFired.current = false;
        return;
      }
      setContextMenu(prev => prev.open ? { ...prev, open: false } : prev);
      setBulkContextMenu(prev => prev.open ? { ...prev, open: false } : prev);
    };
    window.addEventListener('click', handleGlobalClick);
    return () => window.removeEventListener('click', handleGlobalClick);
  }, []);

  useEffect(() => {
    if (!contextMenu.open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    contextMenuRef.current?.querySelector('button')?.focus({ preventScroll: true });
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setContextMenu(previous => ({ ...previous, open: false }));
      previousFocus?.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', dismiss);

    const repositionContextMenu = () => {
      const menu = contextMenuRef.current;
      if (!menu) return;

      const rect = menu.getBoundingClientRect();
      const next = clampContextMenuPosition(contextMenu.x, contextMenu.y, rect.width, rect.height);
      if (next.x !== contextMenu.x || next.y !== contextMenu.y) {
        setContextMenu(prev => prev.open ? { ...prev, x: next.x, y: next.y } : prev);
      }
    };

    const frame = window.requestAnimationFrame(repositionContextMenu);
    window.addEventListener('resize', repositionContextMenu);
    window.visualViewport?.addEventListener('resize', repositionContextMenu);
    window.visualViewport?.addEventListener('scroll', repositionContextMenu);

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('keydown', dismiss);
      window.removeEventListener('resize', repositionContextMenu);
      window.visualViewport?.removeEventListener('resize', repositionContextMenu);
      window.visualViewport?.removeEventListener('scroll', repositionContextMenu);
    };
  }, [contextMenu.open, contextMenu.x, contextMenu.y]);

  useEffect(() => {
    if (!bulkContextMenu.open) return;

    const repositionBulkContextMenu = () => {
      const menu = bulkContextMenuRef.current;
      if (!menu) return;

      const rect = menu.getBoundingClientRect();
      const next = clampContextMenuPosition(bulkContextMenu.x, bulkContextMenu.y, rect.width, rect.height);
      if (next.x !== bulkContextMenu.x || next.y !== bulkContextMenu.y) {
        setBulkContextMenu(prev => prev.open ? { ...prev, x: next.x, y: next.y } : prev);
      }
    };

    const frame = window.requestAnimationFrame(repositionBulkContextMenu);
    window.addEventListener('resize', repositionBulkContextMenu);
    window.visualViewport?.addEventListener('resize', repositionBulkContextMenu);
    window.visualViewport?.addEventListener('scroll', repositionBulkContextMenu);

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', repositionBulkContextMenu);
      window.visualViewport?.removeEventListener('resize', repositionBulkContextMenu);
      window.visualViewport?.removeEventListener('scroll', repositionBulkContextMenu);
    };
  }, [bulkContextMenu.open, bulkContextMenu.x, bulkContextMenu.y]);
  useEffect(() => {
    if (!userId) {
      inventoryLoadControllerRef.current?.abort();
      inventoryLoadRequestRef.current += 1;
      setInventory([]);
      setZoomCard(null);
      inventoryOwnerRef.current = undefined;
      setLoading(false);
      return;
    }
    if (inventoryOwnerRef.current !== userId) {
      inventoryOwnerRef.current = userId;
      setInventory([]);
      setZoomCard(null);
      setSelectedCardKeys([]);
      setSelectionMode(false);
      setInventoryLoadError(null);
      setEquipCard(null);
      setFuseModal(null);
      setFuseMaterials({});
      setSaleGroups(null);
      setSaleReceipt('');
      setReportCard(null);
      setContextMenu({ x: 0, y: 0, open: false, channel_id: '', star: 0, card: null });
      setBulkContextMenu({ x: 0, y: 0, open: false, keys: [] });
    }
    void fetchInventory({ showLoading: true });
    return () => {
      inventoryLoadControllerRef.current?.abort();
      inventoryLoadRequestRef.current += 1;
    };
  }, [userId]);

  // 라이브 전환을 감지하면 같은 주기에 DB에 저장된 최신 채널명/프로필 이미지를 카드에도 반영합니다.
  useEffect(() => {
    if (!userId) {
      previousLiveStatusesRef.current = null;
      return;
    }
    if (Object.keys(liveStatuses).length === 0) return;

    const previous = previousLiveStatusesRef.current;
    previousLiveStatusesRef.current = liveStatuses;
    if (!previous) return;

    const hasNewOwnedLive = hasNewlyLiveOwnedStreamer(inventory, liveStatuses, previous);
    if (hasNewOwnedLive) void refreshStreamerCardProfiles();
  }, [inventory, liveStatuses, refreshStreamerCardProfiles, userId]);

  // 방송 중 프로필이 다시 바뀌는 경우도 열린 보관함에 지연 없이 수렴하도록 주기적으로 보정합니다.
  const hasLiveOwnedCard = hasOwnedLiveStreamer(inventory, liveStatuses);
  useEffect(() => {
    if (!userId || !hasLiveOwnedCard) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshStreamerCardProfiles();
    }, 2 * 60_000);
    return () => window.clearInterval(timer);
  }, [hasLiveOwnedCard, refreshStreamerCardProfiles, userId]);

  // 장착 모달을 열 때마다 보유 코스메틱을 최신화 (상점 구매 후 등 상태 불일치로 "미보유" 오류 방지)
  useEffect(() => {
    if (equipCard) fetchMyCosmetics();
  }, [equipCard?.id]);

  const getAvailableCount = (channelId: string, star: number) => {
    return inventoryModel.getAvailableCount(channelId, star);
  };

  const hasEquippedCosmetic = hasEquippedInventoryCosmetic;

  const getInventoryGroupKey = (card: UserCard) =>
    hasEquippedCosmetic(card) ? singleCardKey(card.id) : cardKey(card.channel_id, card.star ?? 0);

  const getCardGroup = (card: UserCard) => inventoryModel.getGroup(getInventoryGroupKey(card))?.cards || [];

  const getAvailableGroupCards = (card: UserCard) => {
    return inventoryModel.getAvailableGroupCards(getInventoryGroupKey(card));
  };
  const getFuseMaterialMax = (channelId: string, baseStar: number, materialStar: number) => {
    const targetReserve = materialStar === baseStar ? 1 : 0;
    return Math.max(0, getAvailableCount(channelId, materialStar) - targetReserve);
  };

  const getSelectedFuseMaterials = (counts = fuseMaterials): FuseMaterial[] =>
    FUSE_STARS
      .map((star) => ({ star, count: Math.max(0, Math.floor(Number(counts[star]) || 0)) }))
      .filter((material) => material.count > 0);

  const hasFuseMaterial = (channelId: string, baseStar: number) =>
    FUSE_STARS.some((materialStar) => getFuseMaterialMax(channelId, baseStar, materialStar) > 0);

  const openFuseModal = (card: UserCard, streamer: Streamer, star: number) => {
    if (!requireAvailabilityReady()) return;
    if (card.stickers?.length) {
      showAlert('작업 불가', '카드를 확대해 스티커를 회수하고 저장한 뒤 강화해 주세요.', 'warning');
      return;
    }
    if (card.is_locked) {
      showAlert('작업 불가', '잠금된 카드는 한계돌파 대상이 될 수 없습니다.', 'warning');
      return;
    }
    const initial: Record<number, number> = {};
    const firstValidStar = FUSE_STARS.find((materialStar) =>
      getFuseMaterialMax(streamer.channel_id, star, materialStar) > 0
      && star + fuseMaterialGain(materialStar) <= 5
    );
    if (firstValidStar !== undefined) initial[firstValidStar] = 1;
    setFuseMaterials(initial);
    setFuseModal({ card, streamer, star });
  };

  const adjustFuseMaterial = (materialStar: number, delta: number) => {
    if (!fuseModal) return;
    const max = getFuseMaterialMax(fuseModal.streamer.channel_id, fuseModal.star, materialStar);
    setFuseMaterials((prev) => {
      const nextValue = Math.max(0, Math.min(max, (prev[materialStar] || 0) + delta));
      const next = { ...prev };
      if (nextValue <= 0) delete next[materialStar];
      else next[materialStar] = nextValue;
      return next;
    });
  };

  const fetchMyCosmetics = async () => {
    setMyCosmeticsLoading(true);
    setMyCosmeticsError(false);
    try {
      const res = await apiFetch('/shop/inventory');
      if (!res.ok) throw new Error(`Cosmetic inventory failed: ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data)) throw new TypeError('Invalid cosmetic inventory');
      setMyCosmetics(data);
    } catch {
      setMyCosmeticsError(true);
    } finally {
      setMyCosmeticsLoading(false);
    }
  };

  // 카드에 코스메틱 장착
  const handleEquip = async (cardId: number, itemId: number) => {
    if (!requireAvailabilityReady()) return;
    try {
      const res = await apiFetch(`/cards/${cardId}/equip`, { method: 'POST', body: JSON.stringify({ item_id: itemId }) });
      const data = await res.json();
      if (res.ok) {
        showAlert('장착 완료', data.message || '장착되었습니다.', 'success');
        fetchInventory(); fetchMyCosmetics();
      } else showAlert('장착 실패', data.message || '실패했습니다.', 'error');
    } catch { showAlert('통신 오류', '서버와의 통신 중 오류가 발생했습니다.', 'error'); }
  };

  // 카드에서 코스메틱 해제(반환)
  const handleUnequip = async (cardId: number, type: 'border' | 'name_effect') => {
    if (!requireAvailabilityReady()) return;
    try {
      const res = await apiFetch(`/cards/${cardId}/unequip`, { method: 'POST', body: JSON.stringify({ type }) });
      const data = await res.json();
      if (res.ok) {
        showAlert('해제 완료', data.message || '해제되었습니다.', 'info');
        fetchInventory(); fetchMyCosmetics();
      } else showAlert('해제 실패', data.message || '실패했습니다.', 'error');
    } catch { showAlert('통신 오류', '서버와의 통신 중 오류가 발생했습니다.', 'error'); }
  };

  const groupedInventory = React.useMemo(() => filterAndSortInventoryGroups(inventoryModel.groups, {
    query: searchQuery, liveFilter, isStreamerLive, sortBy
  }), [inventoryModel, searchQuery, liveFilter, isStreamerLive, sortBy]);
  const inventoryPages = Math.max(1, Math.ceil(groupedInventory.length / INVENTORY_PAGE_SIZE));
  const activeInventoryPage = Math.min(inventoryPage, inventoryPages);
  const visibleInventory = groupedInventory.slice((activeInventoryPage - 1) * INVENTORY_PAGE_SIZE, activeInventoryPage * INVENTORY_PAGE_SIZE);
  const filteredSelectionKeys = React.useMemo(() => getSelectableKeys(groupedInventory), [groupedInventory]);
  const allFilteredSelected = filteredSelectionKeys.length > 0 && filteredSelectionKeys.every(key => selectedCardKeySet.has(key));

  useEffect(() => {
    setInventoryPage(1);
  }, [searchQuery, liveFilter, sortBy]);

  useEffect(() => {
    setSelectedCardKeys(previous => {
      const next = previous.filter(key => inventoryModel.getGroup(key));
      return next.length === previous.length ? previous : next;
    });
  }, [inventoryModel]);

  if (!user) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center animate-in fade-in duration-300">
        <div className="max-w-md rounded-3xl border border-border bg-card p-8 shadow-lg">
          <Layers className="mx-auto h-12 w-12 text-primary animate-pulse mb-4" />
          <h2 className="text-xl font-black text-foreground">로그인이 필요한 기능입니다</h2>
          <p className="mt-2 text-xs text-muted-foreground leading-relaxed">
            보관함에서 카드를 확인하려면 치지직 계정으로 로그인해 주세요.
          </p>
        </div>
      </div>
    );
  }

  const fetchInventory = async ({ showLoading = false }: { showLoading?: boolean } = {}) => {
    if (!isAuthed() || !userId) return;

    inventoryLoadControllerRef.current?.abort();
    const controller = new AbortController();
    inventoryLoadControllerRef.current = controller;
    const requestId = ++inventoryLoadRequestRef.current;
    const requestUserId = userId;
    const isCurrent = () => !controller.signal.aborted
      && inventoryLoadRequestRef.current === requestId
      && inventoryUserIdRef.current === requestUserId;

    if (showLoading) setLoading(true);
    setInventoryLoadError(null);
    try {
      const payload = await loadJsonWithDeadline<unknown>(
        signal => apiFetch('/users/me/cards?format=compact', { signal }),
        { timeoutMs: 20_000, parentSignal: controller.signal }
      );
      const cards = normalizeInventoryCardIds(expandInventoryCards<UserCard>(payload));
      if (isCurrent()) applyFreshInventory(cards);
    } catch (error) {
      if (!isCurrent()) return;
      console.error('인벤토리 조회 실패:', error);
      setInventoryLoadError('보유 카드 목록을 불러오지 못했습니다. 다시 시도해 주세요.');
    } finally {
      if (isCurrent()) {
        setLoading(false);
        inventoryLoadControllerRef.current = null;
      }
    }
  };

  // 카드 한계돌파 (선택한 같은 스트리머 카드들을 재료로 소모)
  const handleFuse = async (channelId: string, star: number, materials?: FuseMaterial[]) => {
    if (!requireAvailabilityReady()) return;
    setFuseBusy(true);
    try {
      const body: any = { channel_id: channelId, star };
      if (materials && materials.length > 0) body.materials = materials;
      const res = await apiFetch('/cards/fuse', { method: 'POST', body: JSON.stringify(body) });
      const data = await res.json();
      if (res.ok) {
        showAlert('한계돌파 성공', data.message || '한계돌파에 성공했습니다.', 'success');
        setFuseModal(null);
        setFuseMaterials({});
        await fetchInventory();
      } else {
        showAlert('한계돌파 실패', data.message || '한계돌파에 실패했습니다.', 'error');
      }
    } catch {
      showAlert('통신 오류', '서버와의 통신 중 오류가 발생했습니다.', 'error');
    } finally {
      setFuseBusy(false);
    }
  };

  const openSale = (quantities: Record<string, number>) => {
    if (!requireAvailabilityReady()) return;
    const groups: SaleGroup[] = [];
    for (const [key, count] of Object.entries(quantities)) {
      const group = inventoryModel.getGroup(key);
      if (group?.kind !== 'normal' || !group.card.streamer || group.availableCount < 1) continue;
      groups.push({
        channelId: group.card.channel_id, name: group.card.streamer.name, star: group.star,
        available: group.availableCount, initialCount: Math.min(count, group.availableCount)
      });
    }
    if (groups.length) setSaleGroups(groups);
    else toast('판매 가능한 카드가 없습니다.');
  };

  const isCardGroupHidden = (card: UserCard) => {
    const group = getCardGroup(card);
    return group.length > 0 && group.every(c => c.is_hidden);
  };

  const handleToggleHidden = async (card: UserCard) => {
    const star = card.star ?? 0;
    const hidden = !isCardGroupHidden(card);
    try {
      const res = await apiFetch('/cards/visibility', {
        method: 'PATCH',
        body: JSON.stringify({ channel_id: card.channel_id, star, hidden })
      });
      const data = await res.json();
      showAlert(res.ok ? '설정 완료' : '설정 실패', data.message || '', res.ok ? 'success' : 'error');
      if (res.ok) fetchInventory();
    } catch {
      showAlert('통신 오류', '카드 숨김 설정 중 오류가 발생했습니다.', 'error');
    }
  };

  const handleToggleFavorite = async (card: UserCard) => {
    try {
      const res = await apiFetch(`/cards/${card.id}/favorite`, {
        method: 'PATCH',
        body: JSON.stringify({ favorite: card.favorite_order == null })
      });
      const data = await res.json();
      showAlert(res.ok ? '설정 완료' : '설정 실패', data.message || '', res.ok ? 'success' : 'error');
      if (res.ok) fetchInventory();
    } catch {
      showAlert('통신 오류', '즐겨찾기 설정 중 오류가 발생했습니다.', 'error');
    }
  };

  const handleToggleLocked = async (card: UserCard, locked = !card.is_locked) => {
    if (!requireAvailabilityReady()) return;
    try {
      const res = await apiFetch(`/cards/${card.id}/lock`, {
        method: 'PATCH',
        body: JSON.stringify({ locked })
      });
      const data = await res.json();
      showAlert(res.ok ? '설정 완료' : '설정 실패', data.message || '', res.ok ? 'success' : 'error');
      if (res.ok) {
        await fetchInventory();
      }
    } catch {
      showAlert('통신 오류', '카드 잠금 설정 중 오류가 발생했습니다.', 'error');
    }
  };

  const getCardsBySelectionKeys = (keys: string[]) => inventoryModel.getCardsForKeys(keys);

  const buildBulkSellQuantitiesFromKeys = (keys: string[]) => inventoryModel.getBulkSellQuantities(keys);

  const openBulkSelectionMenu = (event: React.MouseEvent | { clientX: number; clientY: number }, keys = selectedCardKeys) => {
    if (!selectionMode) return;
    const effectiveKeys = Array.from(new Set(keys));
    if (effectiveKeys.length === 0) {
      toast('선택된 카드가 없습니다.');
      return;
    }
    const menuPosition = clampContextMenuPosition(event.clientX, event.clientY);
    setContextMenu(prev => prev.open ? { ...prev, open: false } : prev);
    setBulkContextMenu({ x: menuPosition.x, y: menuPosition.y, open: true, keys: effectiveKeys });
  };

  const runSelectedCardUpdates = async (
    cards: UserCard[],
    setting: 'favorite' | 'hidden' | 'locked',
    failureMessage: string,
  ) => {
    if (setting === 'locked' && !requireAvailabilityReady()) return;
    if (bulkSettingsBusyRef.current) return;
    if (cards.length === 0) {
      toast('선택된 카드가 없습니다.');
      return;
    }

    bulkSettingsBusyRef.current = true;
    setBulkSettingsProgress({ completed: 0, total: cards.length });
    let success = 0;
    let failed = 0;
    try {
      for (let index = 0; index < cards.length; index += 200) {
        const batch = cards.slice(index, index + 200);
        try {
          const res = await apiFetch('/cards/bulk-settings', {
            method: 'PATCH',
            body: JSON.stringify({ setting, updates: batch.map(card => ({
              card_id: card.id,
              value: setting === 'favorite' ? card.favorite_order == null : setting === 'hidden' ? !card.is_hidden : !card.is_locked
            })) })
          });
          const data = await res.json();
          const succeeded = res.ok && Array.isArray(data.succeededIds) ? new Set(data.succeededIds) : new Set();
          const succeededCount = batch.filter(card => succeeded.has(card.id)).length;
          success += succeededCount;
          failed += batch.length - succeededCount;
        } catch {
          failed += batch.length;
        }
        setBulkSettingsProgress({ completed: Math.min(index + batch.length, cards.length), total: cards.length });
      }
      if (success > 0) {
        showAlert('설정 완료', `${success}장의 카드에 적용했습니다.${failed > 0 ? ` ${failed}장은 처리하지 못했습니다.` : ''}`, failed > 0 ? 'warning' : 'success');
        await fetchInventory();
      } else {
        showAlert('설정 실패', failureMessage, 'error');
      }
    } finally {
      bulkSettingsBusyRef.current = false;
      setBulkSettingsProgress(null);
    }
  };
  return (
    <div className="space-y-8 animate-in fade-in duration-300">

      {/* 인벤토리 (보관함) 영역 */}
      <section data-tour="inventory-list" className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center justify-between w-full sm:w-auto">
            <div className="flex min-w-0 flex-wrap items-center gap-2.5">
              <h3 className="text-base font-bold flex items-center gap-2">
                <Layers className="h-4.5 w-4.5 text-primary" /> 나의 카드 보관함 ({inventory.length}장)
              </h3>
              <span className="text-xs font-semibold text-muted-foreground">{fragmentBalanceText(user.ticketFragments)}</span>
              <button
                type="button"
                onClick={() => setBroadcastMode((prev) => !prev)}
                className={`group inline-flex shrink-0 items-center gap-2 rounded-full border px-2 py-1.5 text-[10px] font-black shadow-sm transition-all duration-200 hover:-translate-y-0.5 ${
                  broadcastMode
                    ? 'border-sky-300/70 bg-sky-400/15 text-sky-600 shadow-sky-500/15 dark:border-sky-400/35 dark:bg-sky-400/12 dark:text-sky-200'
                    : 'border-border bg-card/85 text-muted-foreground hover:border-primary/25 hover:bg-secondary/70 hover:text-foreground'
                }`}
                aria-pressed={broadcastMode}
                title="방송 모드: 보유 카드를 모두 0성 이미지로 표시합니다"
              >
                <span className="leading-none">방송</span>
                <span className={`relative h-[18px] w-9 rounded-full p-0.5 transition-colors duration-300 ${
                  broadcastMode
                    ? 'bg-gradient-to-r from-sky-400 to-cyan-300 shadow-inner shadow-sky-700/20'
                    : 'bg-muted-foreground/20 shadow-inner'
                }`}>
                  <span className={`absolute left-0.5 top-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-white shadow-sm ring-1 ring-black/5 transition-transform duration-300 ease-out ${
                    broadcastMode ? 'translate-x-[18px]' : 'translate-x-0'
                  }`}>
                    <span className={`h-1.5 w-1.5 rounded-full transition ${
                      broadcastMode ? 'bg-sky-400 scale-100' : 'bg-muted-foreground/35 scale-75'
                    }`} />
                  </span>
                </span>
              </button>
            </div>
          </div>

          <div data-tour="inventory-filters" className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto mt-2 sm:mt-0">
            {/* 라이브 상태 필터링 */}
            <select
              aria-label="방송 상태 필터"
              value={liveFilter}
              onChange={(e: any) => setLiveFilter(e.target.value)}
              className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
            >
              <option value="all">전체 방송 상태</option>
              <option value="live">🟢 방송 중</option>
              <option value="offline">⚫ 방송 아님</option>
            </select>

            {/* 정렬 방식 필터링 */}
            <select
              aria-label="카드 정렬"
              value={sortBy}
              onChange={(e: any) => setSortBy(e.target.value)}
              className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
            >
              <option value="acquired-desc">최신 획득순</option>
              <option value="acquired-asc">과거 획득순</option>
              <option value="count-desc">카드 수 많은 순</option>
              <option value="serial-asc">카드 번호 낮은 순</option>
              <option value="name-asc">이름 가나다순</option>
              <option value="name-desc">이름 역순</option>
              <option value="star-desc">등급 높은순</option>
              <option value="star-asc">등급 낮은순</option>
            </select>

            <div className="relative flex-1 sm:flex-initial">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                placeholder="스트리머 검색"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full sm:w-44 rounded-lg border border-border bg-card pl-8 pr-3 py-1.5 text-xs focus:border-primary focus:outline-none"
              />
            </div>

            <button
              type="button"
              aria-pressed={selectionMode}
              onClick={() => {
                setSelectionMode(!selectionMode);
                if (selectionMode) setSelectedCardKeys([]);
              }}
              className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-xs font-bold text-primary"
            >
              다중선택
            </button>
          </div>
        </div>

        {bulkSettingsProgress && <p role="status" className="rounded-xl bg-primary/10 p-3 text-xs font-bold text-primary">카드 설정 적용 중 {bulkSettingsProgress.completed.toLocaleString()} / {bulkSettingsProgress.total.toLocaleString()}장</p>}
        {saleReceipt && <p role="status" className="rounded-xl bg-primary/10 p-3 text-sm font-bold">{saleReceipt}</p>}
        {inventoryLoadError && <div role="alert" className="rounded-xl bg-secondary p-3 text-sm">
          {inventoryLoadError} <button onClick={() => void fetchInventory({ showLoading: true })} className="font-bold">다시 시도</button>
        </div>}
        {/* 보관함 카드 그리드 (로딩 중 상태 추가하여 빈 안내 문구 오노출 해결) */}
        {loading ? (
          <div className="flex flex-col items-center justify-center py-20 gap-3">
            <div className="h-10 w-10 animate-spin rounded-full border-4 border-primary border-t-transparent"></div>
            <p className="text-xs text-muted-foreground">보유 카드 목록을 불러오는 중입니다...</p>
          </div>
        ) : inventoryLoadError && inventory.length === 0 ? (
          <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 py-12 text-center text-xs text-muted-foreground">
            <p>{inventoryLoadError}</p>
            <button type="button" onClick={() => void fetchInventory({ showLoading: true })} className="mt-3 rounded-lg bg-primary px-4 py-2 font-bold text-primary-foreground">다시 시도</button>
          </div>
        ) : groupedInventory.length === 0 ? (
          <div className="rounded-2xl border border-border/80 border-dashed py-12 text-center text-xs text-muted-foreground">
            {searchQuery ? '검색된 카드가 없습니다.' : '보유 중인 스트리머 카드가 없습니다. 상단에서 소환을 완료해 주세요!'}
          </div>
        ) : (() => {
          return (
            <div className="relative">
              {/* 선택 모드 안내 바 */}
              {selectionMode && (
                <div data-tour="inventory-bulk-actions" className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-xl bg-primary/10 border border-primary/20 p-3.5 animate-in slide-in-from-top-3 duration-200">
                  <div>
                    <span className="h-2 w-2 rounded-full bg-primary animate-ping"></span>
                    <span className="text-[0.75rem] font-bold text-foreground">
                      카드를 다중 선택 중입니다 ({selectedCardKeys.length}묶음 선택됨)
                    </span>
                    <p className="mt-1 text-[11px] text-muted-foreground">전체선택은 현재 검색·필터 결과 {filteredSelectionKeys.length.toLocaleString()}묶음에 적용됩니다.</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" disabled={allFilteredSelected} onClick={() => setSelectedCardKeys(previous => Array.from(new Set([...previous, ...filteredSelectionKeys])))} className="rounded-lg border border-primary/30 px-3 py-1.5 text-[0.7rem] font-bold text-primary disabled:opacity-40">전체선택</button>
                    <button type="button" disabled={selectedCardKeys.length === 0} onClick={() => setSelectedCardKeys([])} className="rounded-lg border border-border px-3 py-1.5 text-[0.7rem] font-bold disabled:opacity-40">전체해제</button>
                    <button
                      onClick={() => {
                        if (selectedCardKeys.length === 0) {
                          toast('선택된 카드가 없습니다.');
                          return;
                        }
                        // 선택된 카드 정보 기반으로 일괄 판매 초기화
                        const quantities = buildBulkSellQuantitiesFromKeys(selectedCardKeys);
                        if (Object.keys(quantities).length === 0) {
                          toast('일괄 판매할 수 있는 카드가 선택되지 않았습니다.');
                          return;
                        }
                        openSale(quantities);
                      }}
                      className="rounded-lg bg-primary px-3 py-1.5 text-[0.7rem] font-extrabold text-primary-foreground hover:bg-primary/95 transition shadow-sm"
                    >
                      선택 카드 일괄판매
                    </button>
                    <button
                      onClick={() => {
                        setSelectedCardKeys([]);
                        setSelectionMode(false);
                      }}
                      className="rounded-lg bg-secondary px-3 py-1.5 text-[0.7rem] font-bold text-muted-foreground hover:bg-secondary/80 transition"
                    >
                      취소
                    </button>
                  </div>
                </div>
              )}

              <InventoryPagination page={activeInventoryPage} pages={inventoryPages} total={groupedInventory.length} onChange={page => { setInventoryPage(page); setContextMenu(previous => ({ ...previous, open: false })); }} />
              <div ref={inventoryGridRef} data-testid="inventory-grid" className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {visibleInventory.map(({ card, count, totalCount, star, key, cards: owned, availableCards: actionCards, lockedCount, hiddenCount }) => {
                  const streamer = card.streamer;
                  if (!streamer) return null;

                  const isSelected = selectedCardKeySet.has(key);
                  const avail = actionCards.length;
                  const actionCard = actionCards[0] || null;

                  // 우클릭 이벤트 핸들러
                  const handleContextMenu = (e: React.MouseEvent) => {
                    e.preventDefault();
                    if (selectionMode) {
                      const nextKeys = isSelected ? selectedCardKeys : [...selectedCardKeys, key];
                      if (!isSelected) setSelectedCardKeys(nextKeys);
                      openBulkSelectionMenu(e, nextKeys);
                      return;
                    }
                    const owned = getCardGroup(card);
                    const availableCard = getAvailableGroupCards(card)[0] || null;

                    const menuPosition = clampContextMenuPosition(e.clientX, e.clientY);
                    setContextMenu({
                      x: menuPosition.x,
                      y: menuPosition.y,
                      open: true,
                      channel_id: streamer.channel_id,
                      star: star,
                      card: availableCard || owned.find(c => c.is_locked) || card
                    });
                  };

                  // 카드 클릭 이벤트 핸들러
                  const handleCardClick = (e: React.MouseEvent) => {
                    if (selectionMode) {
                      e.preventDefault();
                      if (isSelected) {
                        setSelectedCardKeys(selectedCardKeys.filter(selectedKey => selectedKey !== key));
                      } else {
                        setSelectedCardKeys([...selectedCardKeys, key]);
                      }
                    } else {
                      // 롱프레스로 메뉴가 떴다면 직후의 클릭은 무시 (확대 모달이 뜨지 않도록)
                      // 플래그 리셋은 전역 클릭 핸들러에서 처리하여 메뉴가 닫히지 않게 함
                      if (longPressFired.current) return;
                      setZoomCard(card);
                    }
                  };

                  // 마우스 및 터치 롱프레스 핸들링 (모바일에서 길게 누르면 우클릭 메뉴 표시)
                  const startPress = (e: React.MouseEvent | React.TouchEvent) => {
                    if ('button' in e && e.button !== 0) return;
                    cancelLongPress();
                    longPressFired.current = false;
                    // 터치/마우스 좌표 추출 (메뉴 위치용)
                    const point = 'touches' in e ? e.touches[0] : (e as React.MouseEvent);
                    if (!point) return;
                    const x = point?.clientX ?? 0;
                    const y = point?.clientY ?? 0;
                    longPressStartPoint.current = {
                      x,
                      y,
                      scrollX: window.scrollX,
                      scrollY: window.scrollY
                    };
                    longPressTimer.current = setTimeout(() => {
                      const startPoint = longPressStartPoint.current;
                      const scrollDistance = startPoint
                        ? Math.hypot(window.scrollX - startPoint.scrollX, window.scrollY - startPoint.scrollY)
                        : 0;
                      if (!startPoint || scrollDistance > LONG_PRESS_CANCEL_DISTANCE) {
                        cancelLongPress();
                        return;
                      }
                      if (selectionMode) {
                        const nextKeys = selectedCardKeySet.has(key) ? selectedCardKeys : [...selectedCardKeys, key];
                        if (!selectedCardKeySet.has(key)) setSelectedCardKeys(nextKeys);
                        longPressFired.current = true;
                        longPressTimer.current = null;
                        openBulkSelectionMenu({ clientX: x, clientY: y }, nextKeys);
                        if (navigator.vibrate) navigator.vibrate(40);
                        return;
                      }
                      longPressFired.current = true;
                      longPressTimer.current = null;
                      const menuPosition = clampContextMenuPosition(x, y);
                      const owned = getCardGroup(card);
                      const availableCard = getAvailableGroupCards(card)[0] || null;
                      setContextMenu({
                        x: menuPosition.x,
                        y: menuPosition.y,
                        open: true,
                        channel_id: streamer.channel_id,
                        star: star,
                        card: availableCard || owned.find(c => c.is_locked) || card
                      });
                      if (navigator.vibrate) navigator.vibrate(40);
                    }, 500);
                  };

                  const movePress = (e: React.TouchEvent) => {
                    const startPoint = longPressStartPoint.current;
                    const point = e.touches[0];
                    if (!startPoint || !point) return;

                    const touchDistance = Math.hypot(point.clientX - startPoint.x, point.clientY - startPoint.y);
                    const scrollDistance = Math.hypot(window.scrollX - startPoint.scrollX, window.scrollY - startPoint.scrollY);
                    if (touchDistance > LONG_PRESS_CANCEL_DISTANCE || scrollDistance > LONG_PRESS_CANCEL_DISTANCE) {
                      cancelLongPress();
                    }
                  };

                  const endPress = () => {
                    cancelLongPress();
                  };

                  return (
                    <div
                      key={card.id}
                      data-inventory-card={key}
                      data-selected={isSelected}
                      onContextMenu={handleContextMenu}
                      onClick={handleCardClick}
                      onMouseDown={startPress}
                      onMouseUp={endPress}
                      onMouseLeave={endPress}
                      onTouchStart={startPress}
                      onTouchMove={movePress}
                      onTouchEnd={endPress}
                      onTouchCancel={endPress}
                      style={{
                        containerType: 'inline-size',
                        ...(borderClass(card.border) ? {} : (borderStyle(card.border) || {}))
                      }}
                      className={`group relative flex aspect-[5/8] w-full flex-col justify-between overflow-hidden rounded-xl bg-card shadow-md transition duration-300 hover:-translate-y-1 hover:shadow-lg select-none cursor-pointer border border-border/80 ${star >= 1 ? `card-star card-star-${star}` : ''} ${isSelected ? 'ring-4 ring-primary ring-offset-2 ring-offset-background scale-[0.98]' : ''}`}
                    >
                      {/* 프리미엄 테두리 코스메틱 오버레이 */}
                      <CosmeticFrame border={card.border} inventoryPreview />
                      <StickerLayer stickers={card.stickers} />

                      {/* 다중 선택 모드 체크박스 오버레이 */}
                      {selectionMode ? (
                        <button type="button" aria-label={`${streamer.name} ${star}성 선택`} aria-pressed={isSelected}
                          className="absolute top-2.5 left-2.5 z-30 flex h-6 w-6 items-center justify-center rounded-md border border-primary bg-background shadow">
                          {isSelected && <Check className="h-3.5 w-3.5 text-primary" />}
                        </button>
                      ) : (
                        <button type="button" aria-label={`${streamer.name} ${star}성 카드 작업`}
                          onClick={event => {
                            event.stopPropagation();
                            const rect = event.currentTarget.getBoundingClientRect();
                            const position = clampContextMenuPosition(rect.left, rect.bottom);
                            setContextMenu({ ...position, open: true, channel_id: streamer.channel_id, star, card });
                          }}
                          onMouseDown={event => event.stopPropagation()} onTouchStart={event => event.stopPropagation()}
                          className="absolute right-2 top-20 z-30 grid h-8 w-8 place-items-center rounded-full bg-black/65 text-white focus-visible:ring-2">⋯</button>
                      )}

                      {!selectionMode && lockedCount > 0 && (
                        <span
                          title={lockedCount > 1 ? `잠금 카드 ${lockedCount}장` : '잠금 카드'}
                          className="absolute left-2 top-2 z-30 inline-flex h-7 min-w-7 items-center justify-center gap-0.5 rounded-full border border-white/30 bg-slate-950/65 px-1.5 text-[9px] font-black text-white shadow-lg backdrop-blur-md"
                        >
                          <Lock className="h-3.5 w-3.5" />
                          {lockedCount > 1 && <span>{lockedCount}</span>}
                        </span>
                      )}

                      <button
                        data-tour="inventory-favorite-badge"
                        type="button"
                        title={card.favorite_order == null ? '즐겨찾기 고정' : '즐겨찾기 해제'}
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          handleToggleFavorite(card);
                        }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onTouchStart={(event) => event.stopPropagation()}
                        className={`absolute right-2 top-10 z-30 flex h-8 w-8 items-center justify-center rounded-full border border-white/35 shadow-lg backdrop-blur-md transition-all ${
                          card.favorite_order == null
                            ? 'bg-black/20 text-white/70 opacity-0 hover:scale-110 hover:bg-amber-400/90 hover:text-white group-hover:opacity-100'
                            : 'bg-amber-400 text-white opacity-100 ring-2 ring-white/80'
                        }`}
                      >
                        <Star className={`h-4 w-4 ${card.favorite_order == null ? '' : 'fill-current'}`} />
                      </button>

                      {hiddenCount > 0 && (
                        <span
                          title={hiddenCount === count ? '묶음 전체 숨김' : `숨김 카드 ${hiddenCount}장`}
                          className="absolute left-2 top-10 z-30 inline-flex items-center gap-1 rounded-full border border-white/25 bg-slate-950/55 px-2 py-1 text-[9px] font-black text-white shadow-md backdrop-blur-md"
                        >
                          <EyeOff className="h-3 w-3" /> 숨김{hiddenCount > 1 && ` ${hiddenCount}`}
                        </span>
                      )}

                      {/* 카드 이미지 배경 */}
                      <div className="absolute inset-0 z-0">
                        <BlindableCardImage
                          src={inventoryCardImage(streamer, star)}
                          alt={streamer.name}
                          loading="lazy"
                          imageBlindMenuEnabled={false}
                          className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                        />
                      </div>
                      
                      {/* 하단 그라데이션 오버레이 (카드 테두리(z-10)보다 위에 배치하여 테두리 하단도 어둡게 덮음) */}
                      <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/15 to-transparent z-15 pointer-events-none"></div>

                      {/* 카드 콘텐츠 패딩 랩퍼 */}
                      <div className="relative z-20 flex h-full w-full flex-col justify-between p-3 pointer-events-none">
                        {/* 카드 상단 정보 */}
                        <div className="flex items-center justify-between w-full pointer-events-auto">
                          {isStreamerLive(streamer) ? (
                            <span className="rounded bg-red-600 px-1.5 py-0.5 text-[8px] font-bold text-white flex items-center gap-0.5 animate-pulse">
                              <span className="h-1 w-1 rounded-full bg-white"></span> LIVE
                            </span>
                          ) : (
                            <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[8px] font-bold text-zinc-400">
                              OFFLINE
                            </span>
                          )}

                          <div className="flex items-center gap-1">
                            {(totalCount > 1 || avail < totalCount) && (
                              <span className={`rounded px-1.5 py-0.5 text-[8.5px] font-extrabold shadow-sm ${avail === 0 ? 'bg-zinc-700 text-zinc-400' : avail < totalCount ? 'bg-amber-500/90 text-black animate-pulse' : 'bg-primary text-primary-foreground'}`} title={`사용 가능 ${avail}장 / 총 보유 ${totalCount}장`}>
                                {avail}/{totalCount}
                              </span>
                            )}
                            <span className="rounded bg-black/40 px-1.5 py-0.5 text-[8px] font-black text-white/90">
                              No.{String(streamer.serial_number ?? 0).padStart(4, '0')}
                            </span>
                          </div>
                        </div>

                        {/* 카드 하단 정보 */}
                        <div className="space-y-1 text-white block mt-auto pointer-events-auto">
                          {/* 별 등급 표시 */}
                          {star > 0 && (
                            <div className="flex items-center gap-0.5 drop-shadow">
                              {Array.from({ length: star }, (_, i) => (
                                <span key={i} className="text-amber-300 text-[10px] leading-none">★</span>
                              ))}
                            </div>
                          )}
                          <CosmeticName effect={card.name_effect} inventoryPreview className="block text-sm font-bold tracking-tight truncate drop-shadow">{streamer.name}</CosmeticName>
                          <p className="text-[8.5px] text-zinc-300 drop-shadow">{Number(streamer.follower_count || 0).toLocaleString('ko-KR')} 팔로워</p>

                          {/* 한계돌파 버튼 (같은 스트리머 카드를 재료로 소모) */}
                          {(() => {
                            if (selectionMode || star >= 5 || card.stickers?.length) return null;
                            const canFuse = !!actionCard && hasFuseMaterial(streamer.channel_id, star);
                            if (!canFuse) return null;
                            return (
                              <button
                                onClick={(e) => { e.stopPropagation(); openFuseModal(actionCard!, streamer, star); }}
                                className="mt-1 w-full rounded-md bg-amber-500/90 py-1 text-[9px] font-black text-black hover:bg-amber-400 transition"
                              >
                                ⭐ 한계돌파 강화
                              </button>
                            );
                          })()}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              <InventoryPagination page={activeInventoryPage} pages={inventoryPages} total={groupedInventory.length} onChange={page => { setInventoryPage(page); inventoryGridRef.current?.scrollIntoView({ block: 'start' }); }} />
            </div>
          );
        })()}
      </section>

      {/* 한계돌파 강화 모달 */}
      {fuseModal && (() => {
        const { card, streamer, star } = fuseModal;
        const selectedMaterials = getSelectedFuseMaterials();
        const resultStar = calculateFuseResultStar(star, selectedMaterials);
        const selectedCount = selectedMaterials.reduce((sum, material) => sum + material.count, 0);
        const exceedsMax = resultStar > 5;
        const canSubmit = selectedCount > 0 && !exceedsMax && resultStar > star && !fuseBusy;
        const hasEquippedCosmetic = !!(card.border || card.name_effect || (card as any).border_item_id || (card as any).name_effect_item_id);

        return (
          <div
            className="modal-backdrop modal-backdrop-center z-[90] bg-black/60 backdrop-blur-sm animate-in fade-in duration-150"
            onClick={() => {
              if (!fuseBusy) {
                setFuseModal(null);
                setFuseMaterials({});
              }
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-[min(94vw,760px)] max-h-[88vh] overflow-y-auto rounded-[2rem] border border-border/80 bg-card p-4 shadow-2xl sm:p-6 animate-in zoom-in-95 duration-200"
            >
              <div className="mb-4 flex items-start justify-between gap-3">
                <div>
                  <p className="text-[11px] font-black uppercase tracking-[0.2em] text-primary">Limit Break</p>
                  <h3 className="mt-1 text-xl font-black text-foreground">한계돌파 강화</h3>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    같은 스트리머 카드를 재료로 사용해 별 등급을 올립니다. 결과는 최대 5성을 넘을 수 없습니다.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (!fuseBusy) {
                      setFuseModal(null);
                      setFuseMaterials({});
                    }
                  }}
                  className="rounded-full border border-border bg-background/80 p-2 text-muted-foreground transition hover:bg-muted hover:text-foreground"
                  disabled={fuseBusy}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid gap-5 md:grid-cols-[240px,1fr]">
                <div className="rounded-[1.5rem] border border-border/70 bg-muted/30 p-4">
                  <p className="mb-3 text-center text-xs font-black text-foreground">결과 미리보기</p>
                  <div className="mx-auto w-40">
                    <div
                      style={{
                        height: '256px',
                        containerType: 'inline-size'
                      }}
                      className={`relative flex flex-col justify-between overflow-hidden rounded-2xl border border-border/80 bg-card shadow-xl ${resultStar >= 1 && resultStar <= 5 ? `card-star card-star-${resultStar}` : ''}`}
                    >
                      <div className="absolute inset-0 z-0 flex items-center justify-center bg-gradient-to-br from-slate-200 via-slate-300 to-slate-400 text-7xl font-black text-slate-500 dark:from-slate-700 dark:via-slate-800 dark:to-slate-950 dark:text-slate-500">
                        ?
                      </div>
                      <div className="absolute inset-0 z-10 bg-gradient-to-t from-black/85 via-black/15 to-transparent pointer-events-none" />
                      <div className="relative z-20 flex h-full flex-col justify-between p-3 text-white">
                        <div className="flex justify-end">
                          <span className="rounded bg-black/45 px-1.5 py-0.5 text-[8px] font-black text-white/90">
                            No.{String(streamer.serial_number ?? 0).padStart(4, '0')}
                          </span>
                        </div>
                        <div className="space-y-1">
                          <div className="flex items-center gap-0.5 drop-shadow">
                            {Array.from({ length: Math.max(0, Math.min(resultStar, 5)) }, (_, i) => (
                              <span key={i} className="text-amber-300 text-[11px] leading-none">★</span>
                            ))}
                          </div>
                          <span className="block truncate text-sm font-black drop-shadow">{streamer.name}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="mt-3 rounded-2xl bg-background/75 p-3 text-center">
                    <p className="text-xs font-black text-foreground">
                      {star}성 → <span className={exceedsMax ? 'text-destructive' : 'text-primary'}>{resultStar}성</span>
                    </p>
                    <p className="mt-1 text-[11px] text-muted-foreground">일러스트는 한계돌파 완료 후 공개됩니다.</p>
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="rounded-[1.5rem] border border-primary/20 bg-primary/5 p-3">
                    <p className="text-sm font-black text-foreground">{streamer.name} {star}성 카드 강화</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                      같은 별의 카드를 재료로 쓸 때는 대상 카드 1장을 제외한 수량만 선택할 수 있습니다.
                    </p>
                  </div>
                  {hasEquippedCosmetic && (
                    <div className="rounded-[1.25rem] border border-amber-400/30 bg-amber-400/10 p-3 text-[11px] font-bold leading-relaxed text-amber-700 dark:text-amber-200">
                      한계돌파가 완료되면 대상 카드에 장착된 코스메틱은 자동으로 해제되어 보유함으로 돌아갑니다.
                    </div>
                  )}

                  <div className="space-y-2">
                    {FUSE_STARS.map((materialStar) => {
                      const max = getFuseMaterialMax(streamer.channel_id, star, materialStar);
                      const current = fuseMaterials[materialStar] || 0;
                      return (
                        <div
                          key={materialStar}
                          className={`flex items-center justify-between gap-3 rounded-2xl border p-3 transition ${
                            max > 0 ? 'border-border bg-background/80' : 'border-border/50 bg-muted/35 opacity-60'
                          }`}
                        >
                          <div>
                            <p className="text-sm font-black text-foreground">{materialStar}성 재료</p>
                            <p className="text-[11px] text-muted-foreground">
                              사용 가능 {max.toLocaleString()}장 · 1장당 +{fuseMaterialGain(materialStar)}성
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => adjustFuseMaterial(materialStar, -1)}
                              disabled={current <= 0 || fuseBusy}
                              className="h-8 w-8 rounded-full border border-border bg-muted text-sm font-black text-foreground transition hover:bg-primary/10 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              -
                            </button>
                            <input
                              type="number"
                              min={0}
                              max={max}
                              value={current}
                              disabled={max <= 0 || fuseBusy}
                              onChange={(e) => {
                                const nextValue = Math.max(0, Math.min(max, Math.floor(Number(e.target.value) || 0)));
                                setFuseMaterials((prev) => {
                                  const next = { ...prev };
                                  if (nextValue <= 0) delete next[materialStar];
                                  else next[materialStar] = nextValue;
                                  return next;
                                });
                              }}
                              className="h-8 w-16 rounded-xl border border-border bg-card text-center text-sm font-black text-foreground outline-none focus:border-primary"
                            />
                            <button
                              type="button"
                              onClick={() => adjustFuseMaterial(materialStar, 1)}
                              disabled={current >= max || fuseBusy}
                              className="h-8 w-8 rounded-full border border-border bg-muted text-sm font-black text-foreground transition hover:bg-primary/10 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {(selectedCount === 0 || exceedsMax) && (
                    <div className={`rounded-2xl border p-3 text-xs font-bold leading-relaxed ${
                      exceedsMax
                        ? 'border-destructive/30 bg-destructive/10 text-destructive'
                        : 'border-amber-400/30 bg-amber-400/10 text-amber-700 dark:text-amber-200'
                    }`}>
                      {exceedsMax
                        ? `현재 선택은 ${resultStar}성이 되어 최고 등급(5성)을 초과합니다. 재료 수량을 줄여 주세요.`
                        : '한계돌파에 사용할 재료 카드를 선택해 주세요.'}
                    </div>
                  )}

                  <div className="flex flex-col gap-2 sm:flex-row">
                    <button
                      type="button"
                      onClick={() => handleFuse(streamer.channel_id, star, selectedMaterials)}
                      disabled={!canSubmit}
                      className="flex-1 rounded-2xl bg-primary px-4 py-3 text-sm font-black text-primary-foreground shadow-lg shadow-primary/20 transition hover:scale-[1.01] hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:scale-100"
                    >
                      {fuseBusy ? '한계돌파 중...' : `${Math.min(resultStar, 5)}성으로 한계돌파`}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (!fuseBusy) {
                          setFuseModal(null);
                          setFuseMaterials({});
                        }
                      }}
                      disabled={fuseBusy}
                      className="rounded-2xl border border-border bg-background px-4 py-3 text-sm font-black text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      취소
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 카드 확대(상세) 모달 — 카드 외 영역 클릭 시 닫힘 */}
      {zoomCard && (() => {
        const live = inventoryModel.cardsById.get(zoomCard.id) || zoomCard;
        const s = live.streamer;
        if (!s) return null;
        const star = live.star || 0;
        return (
          <StickerEditor key={live.id} cardId={live.id} stickers={live.stickers ?? EMPTY_STICKERS}
            cardsById={inventoryModel.cardsById}
            onViewCard={id => setZoomCard(inventoryModel.cardsById.get(id) ?? null)}
            onClose={() => setZoomCard(null)}
            onSaved={stickers => {
              if (inventoryUserIdRef.current !== userId) return;
              inventoryLoadControllerRef.current?.abort();
              inventoryLoadRequestRef.current += 1;
              setLoading(false);
              setInventory(current => current.map(c => c.id === live.id ? { ...c, stickers } : c));
            }}>
                <div
                  style={{
                    width: '100%',
                    height: '100%',
                    containerType: 'inline-size',
                    ...(borderClass(live.border) ? {} : (borderStyle(live.border) || {}))
                  }}
                  className={`card-3d-surface relative flex flex-col justify-between overflow-hidden rounded-xl bg-card shadow-2xl border border-border/80 animate-in zoom-in-95 duration-200 ${star >= 1 ? `card-star card-star-${star}` : ''}`}
                >
                  {/* 프리미엄 테두리 코스메틱 오버레이 */}
                  <CosmeticFrame border={live.border} />

                  {/* 카드 이미지 배경 */}
                  <div className="absolute inset-0 z-0">
                    <BlindableCardImage src={inventoryCardImage(s, star)} alt={s.name} imageBlindMenuEnabled={false} className="h-full w-full object-cover" />
                  </div>
                  
                  {/* 하단 그라데이션 오버레이 (카드 테두리(z-10)보다 위에 배치하여 테두리 하단도 어둡게 덮음) */}
                  <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/15 to-transparent z-15 pointer-events-none"></div>

                  {/* 카드 콘텐츠 패딩 랩퍼 */}
                  <div className="relative z-20 flex h-full w-full flex-col justify-between p-[5cqw] pointer-events-none">
                    {/* 상단 정보 */}
                    <div className="flex items-center justify-between w-full pointer-events-auto">
                      {isStreamerLive(s) ? (
                        <span className="rounded bg-red-600 px-1.5 py-0.5 text-[3.6cqw] font-bold text-white flex items-center gap-0.5 animate-pulse">
                          <span className="h-1 w-1 rounded-full bg-white"></span> LIVE
                        </span>
                      ) : (
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[3.6cqw] font-bold text-zinc-400">OFFLINE</span>
                      )}
                      <span className="rounded bg-black/40 px-1.5 py-0.5 text-[3.6cqw] font-black text-white/90">
                        No.{String(s.serial_number ?? 0).padStart(4, '0')}
                      </span>
                    </div>

                    {/* 하단 정보 */}
                    <div className="space-y-1 text-white block mt-auto pointer-events-auto">
                      {star > 0 && (
                        <div className="flex items-center gap-0.5 drop-shadow">
                          {Array.from({ length: star }, (_, i) => (
                            <span key={i} className="text-amber-300 text-[4.5cqw] leading-none">★</span>
                          ))}
                        </div>
                      )}
                      <CosmeticName effect={live.name_effect} className="block text-[6.25cqw] font-bold tracking-tight truncate drop-shadow">{s.name}</CosmeticName>
                      <p className="text-[3.8cqw] text-zinc-300 drop-shadow">{Number(s.follower_count || 0).toLocaleString('ko-KR')} 팔로워</p>
                    </div>
                  </div>
                </div>
          </StickerEditor>
        );
      })()}

      {/* 다중선택 우클릭 컨텍스트 메뉴 오버레이 */}
      {selectionMode && bulkContextMenu.open && (() => {
        const selectedCards = getCardsBySelectionKeys(bulkContextMenu.keys);
        const sellQuantities = buildBulkSellQuantitiesFromKeys(bulkContextMenu.keys);
        const canBulkSell = Object.keys(sellQuantities).length > 0;
        const imageUrls = Array.from(new Set(selectedCards
          .map(card => card.streamer ? inventoryCardImage(card.streamer, card.star || 0) : '')
          .filter(Boolean)));
        if (selectedCards.length === 0) return null;

        const closeBulkMenu = () => setBulkContextMenu(prev => ({ ...prev, open: false }));

        return createPortal(
          <div
            ref={bulkContextMenuRef}
            className="fixed z-[60] max-h-[calc(100dvh-1rem)] w-60 max-w-[calc(100dvw-1rem)] overflow-x-hidden overflow-y-auto rounded-2xl border border-border bg-card/95 py-1.5 shadow-2xl backdrop-blur-md animate-in fade-in duration-100"
            style={{ left: `${bulkContextMenu.x}px`, top: `${bulkContextMenu.y}px` }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="border-b border-border/60 px-4 py-2.5">
              <p className="text-xs font-black text-foreground">선택 카드 작업</p>
              <p className="mt-0.5 text-[10px] font-bold text-muted-foreground">{selectedCards.length.toLocaleString()}장 대상 · 섞인 상태는 각각 반대로 토글됩니다.</p>
            </div>
            <button
              onClick={() => {
                if (!canBulkSell) {
                  toast('일괄 판매할 수 있는 선택 카드가 없습니다.');
                  return;
                }
                openSale(sellQuantities);
                closeBulkMenu();
              }}
              className={`flex w-full items-center gap-2 px-4 py-2 text-left text-xs font-bold ${canBulkSell ? 'text-foreground hover:bg-secondary/80' : 'cursor-not-allowed text-muted-foreground/55'}`}
            >
              💰 선택 카드 일괄 판매
            </button>
            <button
              onClick={async () => {
                closeBulkMenu();
                await runSelectedCardUpdates(
                  selectedCards,
                  'favorite',
                  '즐겨찾기 설정 중 오류가 발생했습니다.'
                );
              }}
              className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs font-bold text-foreground hover:bg-secondary/80"
            >
              ⭐ 즐겨찾기 고정/해제
            </button>
            <button
              onClick={async () => {
                closeBulkMenu();
                await runSelectedCardUpdates(
                  selectedCards,
                  'hidden',
                  '외부 공개 설정 중 오류가 발생했습니다.'
                );
              }}
              className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs font-bold text-foreground hover:bg-secondary/80"
            >
              🙈 외부 공개 숨기기/표시하기
            </button>
            {imageUrls.length > 0 && (
              <button
                onClick={async () => {
                  closeBulkMenu();
                  let success = 0;
                  for (const imageUrl of imageUrls) {
                    const ok = isImageBlinded(imageUrl)
                      ? await unblindImage(imageUrl)
                      : await blindImage(imageUrl);
                    if (ok) success += 1;
                  }
                  showAlert(success > 0 ? '설정 완료' : '설정 실패', success > 0 ? `${success}개 이미지의 블라인드 상태를 변경했습니다.` : '이미지 블라인드 설정 중 오류가 발생했습니다.', success > 0 ? 'success' : 'error');
                }}
                className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs font-bold text-foreground hover:bg-secondary/80"
              >
                🚫 이미지 블라인드/해제
              </button>
            )}
            <button
              onClick={async () => {
                closeBulkMenu();
                await runSelectedCardUpdates(
                  selectedCards,
                  'locked',
                  '카드 잠금 설정 중 오류가 발생했습니다.'
                );
              }}
              className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs font-bold text-foreground hover:bg-secondary/80"
            >
              🔒 카드 전부 잠금/해제
            </button>
            <div className="my-1 border-t border-border/60" />
            <button
              onClick={() => {
                setSelectedCardKeys([]);
                setSelectionMode(false);
                closeBulkMenu();
              }}
              className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs font-bold text-muted-foreground hover:bg-secondary/80"
            >
              ✕ 선택 해제
            </button>
          </div>, document.body
        );
      })()}
      {/* 우클릭 컨텍스트 메뉴 오버레이 */}
      {contextMenu.open && (() => {
        const channelId = contextMenu.channel_id;
        const star = contextMenu.star;
        const menuCard = contextMenu.card;
        const owned = menuCard ? getCardGroup(menuCard) : inventory.filter(c => c.channel_id === channelId && (c.star ?? 0) === star);
        const lockedCard = owned.find(c => c.is_locked);
        const allHidden = owned.length > 0 && owned.every(c => c.is_hidden);
        
        // 가용한 카드 찾기
        const availableCards = menuCard ? getAvailableGroupCards(menuCard) : owned.filter(c => !c.is_locked);
        const availableCard = availableCards[0] || null;

        // 대표로 사용할 카드 객체
        const displayCard = availableCard || lockedCard || contextMenu.card;
        if (!displayCard) return null;
        const displayImageUrl = displayCard.streamer
          ? inventoryCardImage(displayCard.streamer, displayCard.star || 0)
          : '';
        const displayImageBlinded = isImageBlinded(displayImageUrl);
        const canSellSelectedCard = Boolean(availableCard && !hasEquippedCosmetic(availableCard));

        return createPortal(
          <div
            ref={contextMenuRef}
            className="fixed z-[60] max-h-[calc(100dvh-1rem)] w-52 max-w-[calc(100dvw-1rem)] overflow-x-hidden overflow-y-auto rounded-xl border border-border bg-card/95 py-1.5 shadow-xl backdrop-blur-md animate-in fade-in duration-100"
            style={{
              left: `${contextMenu.x}px`,
              top: `${contextMenu.y}px`,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => {
                if (displayCard.streamer) {
                  const targetUrl = isStreamerLive(displayCard.streamer)
                    ? `https://chzzk.naver.com/live/${displayCard.streamer.channel_id}`
                    : `https://chzzk.naver.com/${displayCard.streamer.channel_id}`;
                  window.open(targetUrl, '_blank');
                }
                setContextMenu(prev => ({ ...prev, open: false }));
              }}
              className="w-full text-left px-4 py-2 text-xs font-bold text-foreground hover:bg-secondary/80 flex items-center gap-2"
            >
              📺 스트리머 채널 이동
            </button>
            <button
              onClick={() => {
                if (displayCard.streamer) {
                  if (hasEquippedCosmetic(displayCard)) {
                    showAlert('선택 제외', '코스메틱 장착 카드는 한 장 단위 카드라 일괄 판매에서 제외됩니다.', 'warning');
                  } else {
                    setSelectionMode(true);
                    setSelectedCardKeys([cardKey(displayCard.streamer.channel_id, displayCard.star || 0)]);
                  }
                }
                setContextMenu(prev => ({ ...prev, open: false }));
              }}
              className="w-full text-left px-4 py-2 text-xs font-bold text-foreground hover:bg-secondary/80 flex items-center gap-2"
              >
                ✔️ 다중 선택 모드
              </button>
            <button
              onClick={() => {
                handleToggleFavorite(displayCard);
                setContextMenu(prev => ({ ...prev, open: false }));
              }}
              className="w-full text-left px-4 py-2 text-xs font-bold text-foreground hover:bg-secondary/80 flex items-center gap-2"
            >
              {displayCard.favorite_order == null ? '⭐ 즐겨찾기 고정' : '☆ 즐겨찾기 해제'}
            </button>
            <button
              onClick={() => {
                handleToggleHidden(displayCard);
                setContextMenu(prev => ({ ...prev, open: false }));
              }}
              className="w-full text-left px-4 py-2 text-xs font-bold text-foreground hover:bg-secondary/80 flex items-center gap-2"
            >
              {allHidden ? '👁️ 외부 공개 켜기' : '🙈 외부 공개 숨기기'}
            </button>
            {displayImageUrl && (
              <button
                onClick={async () => {
                  if (displayImageBlinded) await unblindImage(displayImageUrl);
                  else await blindImage(displayImageUrl);
                  setContextMenu(prev => ({ ...prev, open: false }));
                }}
                className="w-full text-left px-4 py-2 text-xs font-bold text-foreground hover:bg-secondary/80 flex items-center gap-2"
              >
                {displayImageBlinded ? '👁️ 이미지 블라인드 해제' : '🚫 같은 이미지 블라인드'}
              </button>
            )}
            {availableCard && (
              <button
                onClick={() => {
                  handleToggleLocked(availableCard, true);
                  setContextMenu(prev => ({ ...prev, open: false }));
                }}
                className="w-full text-left px-4 py-2 text-xs font-bold text-foreground hover:bg-secondary/80 flex items-center gap-2"
              >
                🔒 카드 1장 잠금
              </button>
            )}
            {lockedCard && (
              <button
                onClick={() => {
                  handleToggleLocked(lockedCard, false);
                  setContextMenu(prev => ({ ...prev, open: false }));
                }}
                className="w-full text-left px-4 py-2 text-xs font-bold text-foreground hover:bg-secondary/80 flex items-center gap-2"
              >
                🔓 잠금 카드 1장 해제
              </button>
            )}
            <button
              onClick={() => {
                if (!availableCard) {
                  showAlert('작업 불가', '잠금을 해제한 뒤 이용할 수 있습니다.', 'warning');
                } else {
                  setEquipCard(availableCard);
                }
                setContextMenu(prev => ({ ...prev, open: false }));
              }}
              className={`w-full text-left px-4 py-2 text-xs font-bold flex items-center gap-2 ${!availableCard ? 'text-zinc-500 cursor-not-allowed opacity-55' : 'text-foreground hover:bg-secondary/80'}`}
            >
              🎨 코스메틱 장착
            </button>
            <button
              onClick={() => {
                setZoomCard(displayCard);
                setContextMenu(prev => ({ ...prev, open: false }));
              }}
              className="w-full text-left px-4 py-2 text-xs font-bold text-foreground hover:bg-secondary/80"
            >
              ✨ 스티커 꾸미기{displayCard.stickers?.length ? ' · ' + displayCard.stickers.length + '장' : ''}
            </button>
            <button
              onClick={() => {
                if (!availableCard) {
                  showAlert('작업 불가', '잠금을 해제한 뒤 이용할 수 있습니다.', 'warning');
                } else if (availableCard.stickers?.length) {
                  showAlert('작업 불가', '카드를 확대해 스티커를 회수하고 저장한 뒤 판매해 주세요.', 'warning');
                } else if (hasEquippedCosmetic(availableCard)) {
                  showAlert('작업 불가', '코스메틱 장착 카드는 코스메틱을 해제한 뒤 일반 판매할 수 있습니다.', 'warning');
                } else {
                  openSale({ [getInventoryGroupKey(availableCard)]: 1 });
                }
                setContextMenu(prev => ({ ...prev, open: false }));
              }}
              className={`w-full text-left px-4 py-2 text-xs font-bold flex items-center gap-2 ${!canSellSelectedCard ? 'text-zinc-500 cursor-not-allowed opacity-55' : 'text-foreground hover:bg-secondary/80'}`}
            >
              💰 카드 판매하기
            </button>

            {!displayImageBlinded && hasCustomCardImage(displayCard.streamer, broadcastMode ? 0 : star) && (
              <button
                onClick={() => {
                  setReportCard({ ...displayCard, star: broadcastMode ? 0 : star });
                  setContextMenu(prev => ({ ...prev, open: false }));
                }}
                className="w-full text-left px-4 py-2 text-xs font-bold text-red-500 hover:bg-red-500/10 flex items-center gap-2 border-t border-border/50"
              >🚩 이미지 신고</button>
            )}
          </div>, document.body
        );
      })()}

      {/* 이미지 신고 모달 (자기완결형 컴포넌트로 분리) */}
      {reportCard && (
        <ReportCardModal card={reportCard} onClose={() => setReportCard(null)} onResult={showAlert} />
      )}

      {/* 코스메틱 장착 모달 */}
      {equipCard && (() => {
        const live = inventory.find((c) => c.id === equipCard.id) || equipCard;
        const borders = myCosmetics.filter((m) => m.type === 'border');
        const effects = myCosmetics.filter((m) => m.type === 'name_effect');
        const renderSlot = (type: 'border' | 'name_effect', label: string, equipped: any, items: any[]) => (
          <div className="rounded-xl border border-border bg-secondary/20 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold">{label}</p>
              {equipped && (
                <button onClick={() => handleUnequip(live.id, type)} className="text-[10px] font-bold text-rose-500 hover:underline">해제(반환)</button>
              )}
            </div>
            {items.length === 0 ? (
              <p className="text-[10px] text-muted-foreground">보유한 {label}이(가) 없습니다. 상점에서 구매하세요.</p>
            ) : (
              <div className="grid grid-cols-3 gap-2 max-h-40 overflow-y-auto pr-1">
                {items.map((it) => {
                  const isOn = equipped?.id === it.id;
                  return (
                    <button key={it.id} onClick={() => handleEquip(live.id, it.id)}
                      className={`rounded-lg border p-2 flex flex-col items-center gap-1 transition ${isOn ? 'border-primary ring-2 ring-primary/30' : 'border-border/60 hover:bg-secondary/50'}`}>
                      {type === 'border'
                        ? <div className="relative overflow-hidden rounded bg-card border border-border/80" style={{ width: '32px', height: '51.2px' }}>
                            <div style={{
                              width: '224px',
                              height: '358.4px',
                              transform: 'scale(calc(32 / 224))',
                              transformOrigin: 'top left',
                              position: 'absolute',
                              top: 0,
                              left: 0,
                              pointerEvents: 'none',
                              containerType: 'inline-size',
                              ...(borderClass(it) ? {} : (borderStyle(it) || {}))
                            }}>
                              <CosmeticFrame border={it} />
                            </div>
                          </div>
                        : <CosmeticName effect={it} className="text-sm font-black truncate max-w-full">{it.name}</CosmeticName>}
                      <span className="text-[9px] text-muted-foreground truncate max-w-full">{it.name} ×{it.quantity}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
        return (
          <div className="modal-backdrop z-[80] bg-black/60 backdrop-blur-sm" onClick={() => setEquipCard(null)}>
            <div className="modal-panel modal-panel-md modal-panel-scroll rounded-2xl border border-border bg-card p-5 shadow-2xl animate-in zoom-in-95 duration-200 sm:p-6" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between border-b border-border/60 pb-3">
                <h3 className="text-base font-bold">코스메틱 장착</h3>
                <button onClick={() => setEquipCard(null)} className="text-muted-foreground hover:text-foreground"><X className="h-5 w-5" /></button>
              </div>
              {/* 카드 미리보기 */}
              <div className="mt-4 flex justify-center">
                <div style={{ width: '112px', height: '179.2px', position: 'relative', overflow: 'hidden' }}>
                  <div style={{
                    width: '224px',
                    height: '358.4px',
                    transform: 'scale(0.5)',
                    transformOrigin: 'top left',
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    containerType: 'inline-size',
                    ...(borderClass(live.border) ? {} : (borderStyle(live.border) || {}))
                  }}
                    className={`relative flex flex-col justify-between overflow-hidden rounded-xl bg-card shadow-md border border-border/80 ${(live.star || 0) >= 1 ? `card-star card-star-${live.star}` : ''}`}
                  >
                    <CosmeticFrame border={live.border} />
                    <StickerLayer stickers={live.stickers} />
                    <div className="absolute inset-0 z-0">
                      <BlindableCardImage src={inventoryCardImage(live.streamer, live.star || 0)} alt={live.streamer?.name} imageBlindMenuEnabled={false} className="h-full w-full object-cover opacity-80" />
                    </div>
                    
                    {/* 하단 그라데이션 오버레이 (카드 테두리(z-10)보다 위에 배치하여 테두리 하단도 어둡게 덮음) */}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/15 to-transparent z-15 pointer-events-none"></div>

                    {/* 카드 콘텐츠 패딩 랩퍼 */}
                    <div className="relative z-20 flex h-full w-full flex-col justify-between p-3 pointer-events-none">
                      {/* 카드 상단 정보 */}
                      <div className="flex items-center justify-between w-full pointer-events-auto">
                        {isStreamerLive(live.streamer) ? (
                          <span className="rounded bg-red-600 px-1.5 py-0.5 text-[8px] font-bold text-white flex items-center gap-0.5 animate-pulse">
                            <span className="h-1 w-1 rounded-full bg-white"></span> LIVE
                          </span>
                        ) : (
                          <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[8px] font-bold text-zinc-400">OFFLINE</span>
                        )}
                        <span className="rounded bg-black/40 px-1.5 py-0.5 text-[8px] font-black text-white/90">
                          No.{String(live.streamer?.serial_number ?? 0).padStart(4, '0')}
                        </span>
                      </div>

                      {/* 카드 하단 정보 */}
                      <div className="space-y-1 text-white block mt-auto pointer-events-auto">
                        {(live.star || 0) > 0 && (
                          <div className="flex items-center gap-0.5 drop-shadow">
                            {Array.from({ length: live.star || 0 }, (_, i) => (
                              <span key={i} className="text-amber-300 text-[10px] leading-none">★</span>
                            ))}
                          </div>
                        )}
                        <CosmeticName effect={live.name_effect} className="block text-sm font-bold tracking-tight truncate drop-shadow">{live.streamer?.name}</CosmeticName>
                        <p className="text-[8.5px] text-zinc-300 drop-shadow">{Number(live.streamer?.follower_count || 0).toLocaleString('ko-KR')} 팔로워</p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
              <div className="mt-4 space-y-3">
                {myCosmeticsLoading ? (
                  <p role="status" className="rounded-xl bg-secondary/30 p-4 text-center text-xs font-bold text-muted-foreground">보유 코스메틱을 불러오는 중입니다...</p>
                ) : myCosmeticsError ? (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-center text-xs text-muted-foreground">
                    <p>보유 코스메틱을 불러오지 못했습니다.</p>
                    <button type="button" onClick={() => void fetchMyCosmetics()} className="mt-2 rounded-lg bg-primary px-3 py-1.5 font-bold text-primary-foreground">다시 시도</button>
                  </div>
                ) : (
                  <>
                    {renderSlot('border', '테두리', live.border, borders)}
                    {renderSlot('name_effect', '이름 이펙트', live.name_effect, effects)}
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {saleGroups && <CardSaleDialog groups={saleGroups} userId={user.id} balance={user.ticketFragments ?? 0}
        onClose={() => setSaleGroups(null)} onSold={result => {
          if (inventoryUserIdRef.current !== user.id) return;
          const receipt = cardSaleText(result);
          setSaleReceipt(receipt);
          toast(receipt, 'success');
          setSaleGroups(null);
          setSelectedCardKeys([]);
          setSelectionMode(false);
          void fetchInventory({ showLoading: true });
          void refreshUserData();
        }} />}
    </div>
  );
};
