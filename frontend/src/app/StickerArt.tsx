import { memo, type CSSProperties } from 'react';
import { API_BASE_URL } from '@/lib/api';
import type { PlacedSticker, StickerDefinition, StickerEffect } from '@/lib/stickers';
import styles from './StickerArt.module.css';
import hologram from './sticker-effects/hologram.module.css';
import stardust from './sticker-effects/stardust.module.css';
import foil from './sticker-effects/foil.module.css';
import pearl from './sticker-effects/pearl.module.css';
import prism from './sticker-effects/prism.module.css';
import neon from './sticker-effects/neon.module.css';
import frost from './sticker-effects/frost.module.css';
import confetti from './sticker-effects/confetti.module.css';
import aurora from './sticker-effects/aurora.module.css';
import glint from './sticker-effects/glint.module.css';
import glow from './sticker-effects/glow.module.css';

type Design = Pick<StickerDefinition, 'name' | 'image_url' | 'effect' | 'animated'> & Partial<Pick<PlacedSticker, 'copy_no' | 'rotation'>>;
const assetHost = API_BASE_URL.replace(/\/api\/?$/, '');
const finishes: Record<StickerEffect, string> = {
  plain: '',
  hologram: hologram.finish,
  stardust: stardust.finish,
  foil: foil.finish,
  pearl: pearl.finish,
  prism: prism.finish,
  neon: neon.finish,
  frost: frost.finish,
  confetti: confetti.finish,
  aurora: aurora.finish,
  glint: glint.finish,
  glow: glow.finish,
};

export const StickerArt = memo(function StickerArt({ sticker, animated = false }: { sticker: Design; animated?: boolean }) {
  const full = assetHost + sticker.image_url;
  const still = sticker.animated ? full.replace(/\.webp$/, '-still.webp') : full;
  const src = animated ? full : still;
  const finish = finishes[sticker.effect];
  const radians = (sticker.rotation ?? 0) * Math.PI / 180;
  // Keep repeat copies out of sync without restarting motion during a drag.
  const seed = (sticker.name.charCodeAt(0) || 0) + (sticker.copy_no ?? 1) * 7;
  const phase = animated ? (seed % 19) * -237 : 0;
  return (
    <span className={finish ? styles.art + ' ' + finish : styles.art} data-effect={sticker.effect} data-animated={animated}
      style={{
        '--sticker-mask': 'url(' + JSON.stringify(src) + ')',
        '--still-mask': 'url(' + JSON.stringify(still) + ')',
        '--phase': phase + 'ms',
        '--facing-x': Math.cos(radians),
        '--facing-y': Math.sin(radians)
      } as CSSProperties}>
      <picture>
        {animated && sticker.animated && <source media="(prefers-reduced-motion: reduce)" srcSet={still} />}
        <img src={src} alt={sticker.name} draggable={false} loading={animated ? 'eager' : 'lazy'} decoding="async" />
      </picture>
      {finish && <>
        <span data-coat="ink" aria-hidden="true" />
        <span data-coat="light" aria-hidden="true" />
        <span data-coat="edge" aria-hidden="true" />
      </>}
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
