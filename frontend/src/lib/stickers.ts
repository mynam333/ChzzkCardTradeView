export const STICKER_EFFECTS = {
  plain: '기본',
  hologram: '홀로그램',
  stardust: '별가루',
  foil: '골드 포일',
  pearl: '진주빛',
  prism: '프리즘',
  neon: '네온 라인',
  frost: '서리 결정',
  confetti: '색종이',
  aurora: '오로라',
  glint: '빛의 스윕',
  glow: '반딧불'
} as const;

export type StickerEffect = keyof typeof STICKER_EFFECTS;
export type StickerImage = {
  id: string;
  name: string;
  image_url: string;
  animated?: boolean;
};
export type StickerDefinition = StickerImage & { effect: StickerEffect };
export type StickerPack = {
  item_id: number;
  name: string;
  quantity: number;
  stickers: StickerDefinition[];
};
export type StickerUse = { item_id: number; sticker_id: string; copy_no: number; card_id: number };
export type PlacedSticker = Omit<StickerUse, 'card_id'> & Omit<StickerDefinition, 'id'> & {
  x: number;
  y: number;
  size: number;
  rotation: number;
};

export function parseStickerPack(style: unknown): StickerDefinition[] {
  try {
    const pack = typeof style === 'string' ? JSON.parse(style) : style;
    return Array.isArray(pack?.stickers) ? pack.stickers : [];
  } catch {
    return [];
  }
}
