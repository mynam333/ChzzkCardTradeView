import type { CSSProperties } from 'react';
import { API_BASE_URL } from '@/lib/api';
import type { PlacedSticker, StickerDefinition } from '@/lib/stickers';
import styles from './StickerArt.module.css';

type Design = Pick<StickerDefinition, 'name' | 'image_url' | 'effect' | 'animated'>;
const assetHost = API_BASE_URL.replace(/\/api\/?$/, '');

export function StickerArt({ sticker, animated = false }: { sticker: Design; animated?: boolean }) {
  const full = assetHost + sticker.image_url;
  const still = sticker.animated ? full.replace(/\.webp$/, '-still.webp') : full;
  const src = animated ? full : still;
  const particles = sticker.effect === 'stardust' || sticker.effect === 'glow' || sticker.effect === 'confetti';
  return (
    <span className={styles.art} data-effect={sticker.effect} data-animated={animated}
      style={{ '--sticker-mask': 'url(' + JSON.stringify(src) + ')', '--still-mask': 'url(' + JSON.stringify(still) + ')' } as CSSProperties}>
      <picture>
        {animated && sticker.animated && <source media="(prefers-reduced-motion: reduce)" srcSet={still} />}
        <img src={src} alt={sticker.name} draggable={false} loading={animated ? 'eager' : 'lazy'} decoding="async" />
      </picture>
      {particles && <span className={styles.dust} aria-hidden="true" />}
    </span>
  );
}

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
