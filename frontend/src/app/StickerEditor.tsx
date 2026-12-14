'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft, BringToFront, Check, ChevronRight, ChevronUp, LoaderCircle,
  PackageOpen, RotateCcw, ShoppingBag, Sticker, Undo2, X
} from 'lucide-react';
import { CometCard } from '@/components/ui/comet-card';
import { apiFetch } from '@/lib/api';
import { loadJsonWithDeadline } from '@/lib/inventoryLoad';
import { STICKER_EFFECTS, type PlacedSticker, type StickerDefinition, type StickerPack, type StickerUse } from '@/lib/stickers';
import { StickerArt, StickerLayer } from './StickerArt';
import styles from './StickerEditor.module.css';

interface Props {
  cardId: number;
  cardsById: ReadonlyMap<number, { star?: number; streamer?: { name: string } }>;
  onViewCard: (id: number) => void;
  stickers: PlacedSticker[];
  onSaved: (stickers: PlacedSticker[]) => void;
  onClose: () => void;
  children: React.ReactNode;
}

type Drawer = { packs: StickerPack[]; used: StickerUse[] };
type Drag = {
  pointer: number;
  startX: number;
  startY: number;
  index: number | null;
  sticker: PlacedSticker;
  moved: boolean;
};

const LIMIT = 24;
const identity = (s: Pick<StickerUse, 'item_id' | 'sticker_id' | 'copy_no'>) =>
  [s.item_id, s.sticker_id, s.copy_no].join('/');
const percent = (value: number) => Math.min(100, Math.max(0, Math.round(value * 100) / 100));
const layout = (stickers: PlacedSticker[]) =>
  stickers.map(({ item_id, sticker_id, copy_no, x, y, size, rotation }) => ({ item_id, sticker_id, copy_no, x, y, size, rotation }));

export function StickerEditor({ cardId, cardsById, onViewCard, stickers, onSaved, onClose, children }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [open, setOpen] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 760px)').matches);
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [packId, setPackId] = useState<number | null>(null);
  const [showUses, setShowUses] = useState(false);
  const [original, setOriginal] = useState(stickers);
  const [draft, setDraft] = useState(stickers);
  const [selected, select] = useState<number | null>(null);
  const [ghost, setGhost] = useState<{ sticker: PlacedSticker; x: number; y: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);
  const [conflict, setConflict] = useState<PlacedSticker[] | null>(null);
  const pack = drawer?.packs.find(p => p.item_id === packId);
  const chosen = selected === null ? null : draft[selected];
  const dirty = JSON.stringify(layout(original)) !== JSON.stringify(layout(draft));
  const editing = open && Boolean(pack || chosen || dirty);

  useEffect(() => {
    const element = dialog.current!;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    element.showModal();
    return () => {
      element.close();
      document.body.style.overflow = overflow;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    loadJsonWithDeadline<Drawer>(
      signal => apiFetch('/shop/stickers', { cache: 'no-store', signal }),
      { parentSignal: controller.signal, timeoutMs: 15_000 }
    )
      .then(data => {
        if (!Array.isArray(data.packs) || !Array.isArray(data.used)) throw new Error();
        if (!controller.signal.aborted) setDrawer(data);
      })
      .catch(() => { if (!controller.signal.aborted) setLoadFailed(true); });
    return () => controller.abort();
  }, [open, refresh]);

  // Only index the chosen pack when the drawer changes, never on pointer movement.
  const otherUses = useMemo(() => drawer?.used.filter(
    use => use.item_id === packId && use.card_id !== cardId
  ) ?? [], [drawer, cardId, packId]);
  const reserved = useMemo(() => {
    const copies = new Map<string, Set<number>>();
    for (const use of otherUses) {
      const numbers = copies.get(use.sticker_id) ?? new Set<number>();
      numbers.add(use.copy_no);
      copies.set(use.sticker_id, numbers);
    }
    return copies;
  }, [otherUses]);

  // An unsaved removal frees only this copy on this card. Other cards stay reserved.
  const inventory = useMemo(() => {
    const occupied = new Map<string, Set<number>>();
    for (const s of draft) {
      if (s.item_id !== packId) continue;
      const copies = occupied.get(s.sticker_id) ?? new Set<number>();
      copies.add(s.copy_no);
      occupied.set(s.sticker_id, copies);
    }
    return occupied;
  }, [packId, draft]);

  function close() {
    if (saving || drag.current) return;
    if (dirty) { setOpen(true); setConfirmClose(true); }
    else onClose();
  }

  function replace(items: PlacedSticker[]) {
    setDraft(items);
    setOriginal(items);
    select(null);
    setConflict(null);
    setError('');
    onSaved(items);
  }

  async function save() {
    if (saving || !dirty || drag.current || conflict) return;
    setSaving(true);
    setError('');
    try {
      const response = await apiFetch('/cards/' + cardId + '/stickers', {
        method: 'PUT', signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({ stickers: layout(draft), expected: layout(original) })
      });
      const result = await response.json();
      if (response.status === 409 && Array.isArray(result.stickers)) {
        // A previous save can commit even when its response times out.
        if (JSON.stringify(layout(result.stickers)) === JSON.stringify(layout(draft))) {
          replace(result.stickers);
          setOpen(false);
          return;
        }
        setConflict(result.stickers);
        return;
      }
      if (!response.ok || !Array.isArray(result.stickers)) {
        setError(result.message || '스티커를 저장하지 못했어요. 다시 시도해 주세요.');
        return;
      }
      replace(result.stickers);
      setOpen(false);
    } catch {
      setError('저장 결과를 확인할 수 없어요. 다시 저장해 주세요.');
    } finally { setSaving(false); }
  }

  function update(index: number, patch: Partial<PlacedSticker>) {
    setDraft(items => items.map((s, i) => i === index ? { ...s, ...patch } : s));
  }

  function remove(index: number) {
    setDraft(items => items.filter((_, i) => i !== index));
    select(null);
  }

  function place(sticker: PlacedSticker) {
    if (draft.length >= LIMIT || saving) return;
    select(draft.length);
    setDraft([...draft, sticker]);
  }

  function begin(event: React.PointerEvent<HTMLButtonElement>, sticker: PlacedSticker, index: number | null) {
    if (saving || drag.current || event.button !== 0 || !event.isPrimary) return;
    const { pointerId, currentTarget, clientX, clientY } = event;
    currentTarget.setPointerCapture(pointerId);
    drag.current = { pointer: pointerId, startX: clientX, startY: clientY, sticker, index, moved: false };
    if (index !== null) select(index);
  }

  function move(event: React.PointerEvent) {
    const state = drag.current;
    if (!state || state.pointer !== event.pointerId || !canvas.current) return;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (!state.moved && Math.hypot(dx, dy) < 5) return;
    state.moved = true;
    if (state.index === null) {
      setGhost({ sticker: state.sticker, x: event.clientX, y: event.clientY });
      return;
    }
    const rect = canvas.current.getBoundingClientRect();
    update(state.index, { x: percent(state.sticker.x + dx / rect.width * 100), y: percent(state.sticker.y + dy / rect.height * 100) });
  }

  function end(event: React.PointerEvent, cancel = false) {
    const state = drag.current;
    if (!state || state.pointer !== event.pointerId) return;
    drag.current = null;
    setGhost(null);
    if (state.index !== null) {
      if (cancel) update(state.index, state.sticker);
      return;
    }
    if (cancel || !canvas.current) return;
    if (!state.moved) { place(state.sticker); return; }
    const rect = canvas.current.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) place({ ...state.sticker, x: percent(x * 100), y: percent(y * 100) });
  }

  function keyMove(event: React.KeyboardEvent, index: number) {
    const step = event.shiftKey ? 5 : 1;
    const { x, y } = draft[index];
    switch (event.key) {
      case 'ArrowUp': update(index, { y: percent(y - step) }); break;
      case 'ArrowDown': update(index, { y: percent(y + step) }); break;
      case 'ArrowLeft': update(index, { x: percent(x - step) }); break;
      case 'ArrowRight': update(index, { x: percent(x + step) }); break;
      case 'Delete': case 'Backspace': remove(index); break;
      default: return;
    }
    event.preventDefault();
  }

  function sheetSticker(pack: StickerPack, design: StickerDefinition) {
    const copies = inventory.get(design.id);
    const used = reserved.get(design.id);
    const left = Math.max(0, pack.quantity - (copies?.size ?? 0) - (used?.size ?? 0));
    let copy = 1;
    while (left > 0 && (copies?.has(copy) || used?.has(copy))) copy++;
    const offset = (draft.length % 5) * 4;
    const sticker: PlacedSticker = {
      item_id: pack.item_id, sticker_id: design.id, copy_no: copy, name: design.name, image_url: design.image_url,
      effect: design.effect, animated: design.animated, x: 50 + offset, y: 50 + offset, size: 28, rotation: 0
    };
    return (
      <button type="button" className={styles.seal} key={design.id} disabled={!left || draft.length >= LIMIT}
        aria-label={design.name + (left ? ' 붙이기, ' + left + '장 남음' : ' 사용 중')}
        onPointerDown={e => begin(e, sticker, null)} onClick={e => { if (!e.detail) place(sticker); }}>
        <span className={styles.art}><StickerArt sticker={design} animated={left > 0} /></span>
        <span className={styles.caption}>{design.name}</span>
        <small>{left ? (design.animated ? '움짤 · ' : '') + STICKER_EFFECTS[design.effect] : '사용 중'}</small>
        {left > 1 && <span className={styles.stock}>×{left}</span>}
      </button>
    );
  }

  return (
    <dialog ref={dialog} className={styles.editor} aria-label="카드 확대 및 스티커 꾸미기"
      onCancel={e => { e.preventDefault(); if (confirmClose) setConfirmClose(false); else close(); }}
      onClick={e => { if (e.target === e.currentTarget) close(); }}
      onPointerMove={move} onPointerUp={e => end(e)} onPointerCancel={e => end(e, true)}
      onLostPointerCapture={e => end(e, true)} onDragStart={e => e.preventDefault()}>
      <button type="button" className={styles.close} disabled={saving} aria-label="카드 닫기" onClick={close}><X /></button>
      <div className={styles.workspace} data-expanded={open} onClick={e => { if (e.target === e.currentTarget) close(); }}>
        <div className={styles.canvas} ref={canvas}>
          <CometCard disabled={editing} showGlare={!draft.length} rotateDepth={8} translateDepth={10} className="h-full w-full" innerClassName="h-full w-full">
            <div className={styles.surface}>
              {children}
              {open ? (
                <div className={styles.placements} onPointerDown={e => { if (e.target === e.currentTarget) select(null); }}>
                  {draft.map((item, index) => (
                    <button type="button" key={identity(item)} className={styles.placed} aria-label={item.name + ' 위치 조절'}
                      aria-pressed={selected === index} disabled={saving || confirmClose || Boolean(conflict)}
                      style={{ left: item.x + '%', top: item.y + '%', width: item.size + '%', transform: 'translate(-50%, -50%) rotate(' + item.rotation + 'deg)' }}
                      onPointerDown={e => begin(e, item, index)} onClick={() => select(index)} onFocus={() => select(index)}
                      onKeyDown={e => keyMove(e, index)}>
                      <StickerArt sticker={item} animated />
                    </button>
                  ))}
                </div>
              ) : <StickerLayer stickers={draft} animated />}
            </div>
          </CometCard>
        </div>
        {!open ? (
          <button type="button" className={styles.handle} onClick={() => { setLoadFailed(false); setOpen(true); }}
            aria-label="스티커 서랍 열기" aria-expanded={false}>
            <Sticker size={21} /> 스티커 {dirty && <span>편집 중</span>} <ChevronUp size={16} />
          </button>
        ) : (
          <aside className={styles.drawer} aria-label="스티커 서랍" data-selected={Boolean(chosen)}>
            <header className={styles.header}>
              {pack ? <button type="button" aria-label="팩 목록으로" onClick={() => { setPackId(null); select(null); }}><ArrowLeft size={19} /></button> : <Sticker size={21} />}
              <h2>{pack?.name ?? '스티커 서랍'}</h2>
              {pack && !dirty && <span>{pack.quantity}팩</span>}
              <button type="button" className={styles.fold} disabled={saving || confirmClose || Boolean(conflict)}
                onClick={() => setOpen(false)} aria-label="스티커 서랍 접기" aria-expanded title="서랍 접고 미리보기">
                {dirty && '미리보기'}<ChevronRight size={18} />
              </button>
            </header>
            {confirmClose || conflict ? (
              <div role="alert" className={styles.notice}>
                <p>{confirmClose ? '저장하지 않은 변경 사항을 버리고 닫을까요?' : '스티커 사용 내역이 변경됐어요. 최신 상태를 불러오면 지금 편집한 내용은 사라져요.'}</p>
                {confirmClose ? <>
                  <button type="button" className={styles.primary} onClick={() => setConfirmClose(false)}>계속 편집</button>
                  <button type="button" onClick={onClose}>버리고 닫기</button>
                </> : <button type="button" className={styles.primary} onClick={() => {
                  replace(conflict!); setDrawer(null); setLoadFailed(false); setRefresh(n => n + 1);
                }}>최신 상태 불러오기</button>}
              </div>
            ) : <>
              <div className={styles.contents} key={packId ?? 'all'}>
                {loadFailed ? <div className={styles.notice}>
                  <p>스티커 팩을 불러오지 못했어요.</p>
                  <button type="button" onClick={() => { setLoadFailed(false); setRefresh(n => n + 1); }}>다시 시도</button>
                </div> : !drawer ? <div className={styles.notice} role="status"><LoaderCircle className="animate-spin" />서랍을 여는 중…</div>
                  : pack ? <>
                    <p className={styles.hint}>{draft.length >= LIMIT ? '한 카드에 최대 24장까지 붙일 수 있어요.' : '스티커를 누르거나 카드로 끌어오세요.'}</p>
                    <fieldset className={styles.sheet} disabled={saving}>{pack.stickers.map(design => sheetSticker(pack, design))}</fieldset>
                    {otherUses.length > 0 && <div className={styles.uses}>
                      <button type="button" aria-expanded={showUses} onClick={() => setShowUses(!showUses)}>
                        다른 카드에 붙인 스티커 {otherUses.length}장 {showUses ? '▴' : '▾'}
                      </button>
                      {showUses && <>
                        <p>{dirty ? '변경 사항을 저장하거나 되돌린 뒤 이동할 수 있어요.' : '카드를 열어 스티커를 회수할 수 있어요.'}</p>
                        {otherUses.map(use => {
                          const card = cardsById.get(use.card_id);
                          return <button type="button" key={identity(use)} disabled={dirty || saving || !card?.streamer}
                            onClick={() => onViewCard(use.card_id)}>
                            <span>{pack.stickers.find(s => s.id === use.sticker_id)?.name}</span>
                            <span>{card?.streamer?.name ?? '보관함 새로고침 필요'} {card ? (card.star ?? 0) + '성' : ''}</span>
                            <ChevronRight size={14} />
                          </button>;
                        })}
                      </>}
                    </div>}
                  </> : drawer.packs.length ? (
                    <div className={styles.rack}>
                      {drawer.packs.map(p => (
                        <button type="button" key={p.item_id} onClick={() => { setShowUses(false); setPackId(p.item_id); }} className={styles.pack}>
                          <span className={styles.cover}>
                            {p.stickers.slice(0, 3).map(s => <span key={s.id}><StickerArt sticker={s} /></span>)}
                          </span>
                          <span className={styles.caption}>{p.name}</span>
                          <small>{p.stickers.length}종 · {p.quantity}팩 보유</small>
                        </button>
                      ))}
                    </div>
                  ) : <div className={styles.notice}>
                    <PackageOpen size={32} />
                    <p>아직 보유한 스티커 팩이 없어요.</p>
                    <Link href="/shop?category=sticker_pack#cosmetics" className={styles.primary}><ShoppingBag size={15} />상점에서 팩 보기</Link>
                  </div>}
              </div>
              {draft.length > 0 && <fieldset className={styles.tools} disabled={saving}>
                <div className={styles.layers}>
                  <span>붙인 스티커 {draft.length}</span>
                  <div>
                    {draft.map((s, index) => <button key={identity(s)} type="button" aria-label={s.name + ' 선택'} aria-pressed={selected === index}
                      onClick={() => select(selected === index ? null : index)}><StickerArt sticker={s} /></button>)}
                  </div>
                </div>
                {chosen && selected !== null && <>
                  <label>크기<input type="range" min={6} max={80} value={chosen.size} onChange={e => update(selected, { size: Number(e.target.value) })} /><output>{chosen.size}%</output></label>
                  <label>회전<input type="range" min={-180} max={180} value={chosen.rotation} onChange={e => update(selected, { rotation: Number(e.target.value) })} /><output>{chosen.rotation}°</output></label>
                  <div className={styles.actions}>
                    <button type="button" disabled={selected === draft.length - 1} onClick={() => {
                      setDraft([...draft.filter((_, i) => i !== selected), chosen]); select(draft.length - 1);
                    }}><BringToFront size={15} />맨 앞으로</button>
                    <button type="button" onClick={() => remove(selected)}><Undo2 size={15} />회수</button>
                    <button type="button" onClick={() => select(null)}>선택 해제</button>
                  </div>
                </>}
              </fieldset>}
              {error && <p role="alert" className={styles.error}>{error}</p>}
              {dirty && <footer className={styles.footer}>
                <button type="button" disabled={saving} onClick={() => { setDraft(original); select(null); setError(''); }}><RotateCcw size={15} />원래대로</button>
                <button type="button" disabled={saving} className={styles.primary} onClick={save}><Check size={17} />{saving ? '저장 중…' : '저장'}</button>
              </footer>}
            </>}
          </aside>
        )}
      </div>
      {ghost && <div aria-hidden="true" className={styles.ghost} style={{ left: ghost.x, top: ghost.y }}><StickerArt sticker={ghost.sticker} animated /></div>}
    </dialog>
  );
}
