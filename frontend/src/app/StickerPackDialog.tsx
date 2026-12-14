import { useEffect, useRef } from 'react';
import { ShoppingBag, X } from 'lucide-react';
import { parseStickerPack, STICKER_EFFECTS, type StickerDefinition, type StickerImage } from '@/lib/stickers';
import type { ShopItem } from '@/lib/types';
import { StickerArt } from './StickerArt';

export function PackThumbnail({ stickers }: { stickers: StickerDefinition[] }) {
  const shown = stickers.slice(0, 4);
  return (
    <div className="relative grid h-[7.25rem] w-[min(7rem,100%)] -rotate-3 grid-rows-[1fr_auto] rounded-xl border border-primary/25 bg-gradient-to-br from-card via-card to-primary/10 p-1.5 shadow-[0_3px_0_var(--border),0_5px_10px_#0001]">
      <div className={`grid min-h-0 place-items-center gap-1 px-1 pb-1.5 ${shown.length > 1 ? 'grid-cols-2' : ''}`}>
        {shown.map((sticker, index) => (
          <div key={sticker.id} className={`aspect-square w-full min-w-0 ${shown.length === 1 ? 'max-w-[4rem]' : 'max-w-[2.15rem]'} ${shown.length === 3 && index === 2 ? 'col-span-2' : ''}`}>
            <StickerArt sticker={sticker} />
          </div>
        ))}
      </div>
      <span className="border-t border-dashed border-primary/35 pt-1 text-[10px] font-extrabold text-primary">스티커 {stickers.length}종</span>
    </div>
  );
}

export function StickerSheet({ stickers }: { stickers: (StickerImage | StickerDefinition)[] }) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(4.5rem,100%),1fr))] gap-x-2 gap-y-4 rounded-2xl border border-dashed border-primary/30 bg-gradient-to-br from-secondary/70 via-primary/5 to-secondary/70 p-3">
      {stickers.map(sticker => (
        <li key={sticker.id} className="min-w-0 text-center">
          <div className="mx-auto aspect-square w-full max-w-24 p-1"><StickerArt sticker={sticker} animated /></div>
          <div className="mt-1 break-words text-xs font-bold">{sticker.name}</div>
          {(sticker.animated || 'effect' in sticker) && <div className="mt-0.5 text-[10px] text-muted-foreground">
            {[sticker.animated && '움짤', 'effect' in sticker && STICKER_EFFECTS[sticker.effect]].filter(Boolean).join(' · ')}
          </div>}
        </li>
      ))}
    </ul>
  );
}

interface PackDialogProps {
  item: ShopItem;
  owned: number;
  onClose: () => void;
  onBuy: () => void;
  disabled: boolean;
  buyLabel: string;
}

export function StickerPackDialog({ item, owned, onClose, onBuy, disabled, buyLabel }: PackDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stickers = parseStickerPack(item.style_json);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog ref={dialog} aria-labelledby="pack-title" onCancel={onClose}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[min(92vw,32rem)] overflow-hidden rounded-3xl border border-border bg-card p-0 text-foreground shadow-2xl backdrop:bg-black/65">
      <div className="flex max-h-[89dvh] flex-col">
        <div className="flex flex-none items-start justify-between gap-3 px-5 pb-3 pt-5">
          <div className="min-w-0">
            <h3 id="pack-title" className="break-words text-lg font-black">{item.name}</h3>
            <p className="mt-1 text-xs font-bold text-primary">{stickers.length}종 · 한 팩에 종류별로 1장씩</p>
          </div>
          <button onClick={onClose} aria-label="스티커 팩 미리보기 닫기" className="rounded-full bg-secondary p-2 hover:bg-muted">
            <X className="size-4" />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pb-4">
          {item.description && <p className="mb-3 break-words text-xs leading-relaxed text-muted-foreground">{item.description}</p>}
          <StickerSheet stickers={stickers} />
          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">보관함에서 카드를 확대해 붙여 보세요. 다른 카드로 옮기려면 먼저 회수하세요.</p>
        </div>
        <div className="flex flex-none items-center justify-between gap-2 border-t border-border px-5 py-4">
          <span className="text-xs font-bold text-muted-foreground">보유 {owned}팩</span>
          <button type="button" disabled={disabled} onClick={onBuy} className="flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-xs font-black text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
            <ShoppingBag className="size-4" /> {item.price.toLocaleString()} P · {buyLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
