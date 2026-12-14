import { memo, type CSSProperties } from 'react';
import { API_BASE_URL } from '@/lib/api';
import type { PlacedSticker, StickerDefinition, StickerEffect } from '@/lib/stickers';
import styles from './StickerArt.module.css';

type Design = Pick<StickerDefinition, 'name' | 'image_url' | 'effect' | 'animated'> & { copy_no?: number };
const assetHost = API_BASE_URL.replace(/\/api\/?$/, '');
const ornaments: Partial<Record<StickerEffect, string>> = {
  hologram: 'glints', stardust: 'stardust', foil: 'glints', pearl: 'pearls', prism: 'shards',
  frost: 'frost', confetti: 'confetti', glint: 'glints', glow: 'fireflies'
};

export const StickerArt = memo(function StickerArt({ sticker, animated = false }: { sticker: Design; animated?: boolean }) {
  const full = assetHost + sticker.image_url;
  const still = sticker.animated ? full.replace(/\.webp$/, '-still.webp') : full;
  const src = animated ? full : still;
  const ornament = ornaments[sticker.effect];
  // Keep repeat copies out of sync without restarting motion during a drag.
  const seed = (sticker.name.charCodeAt(0) || 0) + (sticker.copy_no ?? 1) * 7;
  const phase = animated ? (seed % 19) * -237 : 0;
  return (
    <span className={styles.art} data-effect={sticker.effect} data-animated={animated}
      style={{
        '--sticker-mask': 'url(' + JSON.stringify(src) + ')',
        '--still-mask': 'url(' + JSON.stringify(still) + ')',
        '--phase': phase + 'ms',
        '--ornament': ornament && 'url("/sticker-fx/' + ornament + '.svg")'
      } as CSSProperties}>
      <picture>
        {animated && sticker.animated && <source media="(prefers-reduced-motion: reduce)" srcSet={still} />}
        <img src={src} alt={sticker.name} draggable={false} loading={animated ? 'eager' : 'lazy'} decoding="async" />
      </picture>
      {ornament && (
        <span className={styles.accents} aria-hidden="true">
          {animated && <><i /><i /><i /><i /></>}
        </span>
      )}
    </span>
  );
});

export function StickerLayer({ stickers, animated = false }: { stickers?: PlacedSticker[]; animated?: boolean }) {
  if (!stickers?.length) return null;
  return (
    <div className={styles.layer} aria-hidden="true">
      {stickers.map(s => (
        <div key={[s.item_id, s.sticker_id, s.copy_no].join('/')} className={styles.placed}
          style={{ left: s.x + '%', top: s.y + '%', width: s.size + '%', transform: 'translate(-50%, -50%) rotate(' + s.rotation + 'deg)' }}>
          <StickerArt sticker={s} animated={animated} />
        </div>
      ))}
    </div>
  );
}
