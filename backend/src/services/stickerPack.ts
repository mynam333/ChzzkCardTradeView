export const STICKER_EFFECTS = [
  'plain', 'hologram', 'stardust', 'foil', 'pearl', 'prism',
  'neon', 'frost', 'confetti', 'aurora', 'glint', 'glow'
] as const;

export type StickerDefinition = {
  id: string;
  name: string;
  image_url: string;
  animated?: boolean;
  effect: typeof STICKER_EFFECTS[number];
};

function validImageUrl(value: unknown): value is string {
  return typeof value === 'string' && /^\/uploads\/stickers\/[a-f0-9]{64}\.webp$/.test(value);
}

// Sticker IDs are permanent within a shop item. Reordering a sheet must never
// change which design was placed or which copy is available to its owner.
export function parseStickerPack(style: unknown): StickerDefinition[] {
  let parsed = style;
  if (typeof style === 'string') {
    try { parsed = JSON.parse(style); } catch { return []; }
  }
  if (!parsed || typeof parsed !== 'object' || !('stickers' in parsed)) return [];
  return parseStickerRows(parsed.stickers, validImageUrl);
}

export function parseStickerRows(rows: unknown, acceptsImage: (url: unknown) => boolean): StickerDefinition[] {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 24) return [];
  const ids = new Set<string>();
  const result: StickerDefinition[] = [];
  for (const row of rows) {
    if (typeof row?.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(row.id) || ids.has(row.id)) return [];
    if (typeof row.name !== 'string' || !row.name.trim() || row.name.length > 40) return [];
    if (!acceptsImage(row.image_url) || !STICKER_EFFECTS.includes(row.effect)) return [];
    ids.add(row.id);
    result.push({ id: row.id, name: row.name.trim(), image_url: row.image_url, effect: row.effect,
      ...(row.animated === true ? { animated: true } : {}) });
  }
  return result;
}
