import { Response } from 'express';
import { AuthenticatedRequest } from '../middlewares/admin';
import { IS_PRODUCTION } from '../config';
import crypto from 'crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { getUploadsDir } from '../services/storagePaths';
import * as shop from '../services/shopService';
import { parseStickerPack } from '../services/stickerPack';
import { minifyCss } from '../utils/css';
import { publishRealtimeEvent } from '../services/realtimeStream';
import { recordAchievementEvent } from '../services/achievementService';

const fail = (res: Response, msg: string, err?: any) =>
  res.status(500).json({ error: 'InternalServerError', message: msg, details: IS_PRODUCTION ? undefined : err?.message });

const publishShopUpdated = (reason: string, extra: Record<string, unknown> = {}) => {
  publishRealtimeEvent('shop', { reason, ...extra });
};
const SHOP_ITEM_UPDATE_FIELDS = new Set([
  'type',
  'name',
  'description',
  'price',
  'style_json',
  'font_url',
  'font_family',
  'active',
  'purchase_limit',
  'sale_start_at',
  'sale_end_at',
  'limited_total_quantity',
  'sold_quantity'
]);

const isShopItemNotFoundError = (err: any) => err?.code === 'SHOP_ITEM_NOT_FOUND';
const cardCosmeticItems = <T extends { type: unknown }>(items: T[]) => items.filter((item) => shop.isCardCosmeticType(item.type));
const cardCosmeticMap = async (values: Record<number, number>) => {
  const allowedIds = new Set(cardCosmeticItems(await shop.getAllItems()).map((item) => Number(item.id)));
  return Object.fromEntries(Object.entries(values).filter(([id]) => allowedIds.has(Number(id))));
};
/** 상점 활성 아이템 목록 (유저) */
export const getShopItems = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const items = cardCosmeticItems(await shop.getActiveItems());
    const body = JSON.stringify(items);
    const etag = `"shop-items-${crypto.createHash('sha1').update(body).digest('hex')}"`;
    res.set('Cache-Control', 'private, no-cache');
    res.set('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    return res.status(200).type('application/json').send(body);
  } catch (err) { return fail(res, '상점 목록 조회 실패', err); }
};

/** 내 보유 코스메틱 */
export const getMyCosmetics = async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  try {
    return res.status(200).json(cardCosmeticItems(await shop.getUserCosmetics(userId)));
  } catch (err) { return fail(res, '보유 코스메틱 조회 실패', err); }
};

/** 상점 목록 표시용 내 보유 수량 맵 */
export const getMyCosmeticCounts = async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  try {
    res.set('Cache-Control', 'private, no-store');
    return res.status(200).json(await cardCosmeticMap(await shop.getUserCosmeticCounts(userId)));
  } catch (err) { return fail(res, '보유 코스메틱 수량 조회 실패', err); }
};

/** 내 아이템별 구매 횟수 맵 (구매 제한 표시용) */
export const getMyPurchases = async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  try {
    return res.status(200).json(await cardCosmeticMap(await shop.getUserPurchases(userId)));
  } catch (err) { return fail(res, '구매 내역 조회 실패', err); }
};

/** 구매 */
export const buyShopItem = async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  const itemId = Number(req.body.item_id);
  if (!itemId) return res.status(400).json({ error: 'BadRequest', message: '구매할 아이템 ID가 필요합니다.' });
  try {
    const item = await shop.getItem(itemId);
    if (!item || !shop.isCardCosmeticType(item.type)) {
      return res.status(400).json({ error: 'BuyFailed', reason: 'NOT_FOUND', message: '판매 중인 아이템이 아닙니다.' });
    }
    const r = await shop.buyItem(userId, itemId);
    if (!r.ok) {
      const msg = r.reason === 'INSUFFICIENT_POINT' ? '포인트가 부족합니다.'
        : r.reason === 'NOT_FOUND' ? '판매 중인 아이템이 아닙니다.'
        : r.reason === 'LIMIT_REACHED' ? '이 아이템의 최대 구매 갯수에 도달했습니다.'
        : r.reason === 'SALE_NOT_STARTED' ? '아직 판매가 시작되지 않은 한정 상품입니다.'
        : r.reason === 'SALE_ENDED' ? '판매 기간이 종료된 한정 상품입니다.'
        : r.reason === 'SOLD_OUT' ? '준비된 한정 수량이 모두 판매되었습니다.'
        : '구매에 실패했습니다.';
      return res.status(400).json({ error: 'BuyFailed', reason: r.reason, message: msg });
    }
    if (r.catalogChanged) {
      publishShopUpdated('item_purchased', { itemId });
    }
    recordAchievementEvent({
      userId,
      eventType: 'shop.purchase',
      eventKey: `shop:purchase:${userId}:${itemId}:${crypto.randomUUID()}`,
      metadata: { item_id: itemId },
      stats: { 'shop.purchase.count': 1 },
      refreshSnapshots: true
    }).catch(() => undefined);
    return res.status(200).json({ message: '구매가 완료되었습니다.', catalogChanged: !!r.catalogChanged });
  } catch (err) { return fail(res, '구매 처리 실패', err); }
};

/** 카드에 코스메틱 장착 */
export const equipToCard = async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  const cardId = Number(req.params.card_id);
  const itemId = Number(req.body.item_id);
  if (!cardId || !itemId) return res.status(400).json({ error: 'BadRequest', message: '카드 ID와 아이템 ID가 필요합니다.' });
  try {
    const r = await shop.equipCosmetic(userId, cardId, itemId);
    if (!r.ok) {
      const msg = r.reason === 'NOT_OWNED' ? '보유하지 않은 코스메틱입니다.'
        : r.reason === 'CARD_NOT_FOUND' ? '내 카드가 아닙니다.'
        : r.reason === 'CARD_IN_MARKET' ? '판매 중인 카드의 코스메틱은 변경할 수 없습니다.'
        : '장착에 실패했습니다.';
      return res.status(400).json({ error: 'EquipFailed', reason: r.reason, message: r.reason === 'CARD_LOCKED' ? '잠금된 카드에는 코스메틱을 장착할 수 없습니다.' : msg });
    }
    recordAchievementEvent({
      userId,
      eventType: 'cosmetic.equip',
      eventKey: `cosmetic:equip:${userId}:${cardId}:${itemId}:${crypto.randomUUID()}`,
      metadata: { card_id: cardId, item_id: itemId },
      stats: { 'cosmetic.equip.count': 1 },
      refreshSnapshots: true
    }).catch(() => undefined);
    return res.status(200).json({ message: '장착되었습니다.' });
  } catch (err) { return fail(res, '장착 처리 실패', err); }
};

/** 카드에서 코스메틱 해제(반환) */
export const unequipFromCard = async (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized', message: '로그인이 필요합니다.' });
  const cardId = Number(req.params.card_id);
  const type = req.body.type;
  if (!cardId || !['border', 'name_effect'].includes(type)) {
    return res.status(400).json({ error: 'BadRequest', message: '카드 ID와 종류(border|name_effect)가 필요합니다.' });
  }
  try {
    const r = await shop.unequipCosmetic(userId, cardId, type);
    if (!r.ok) return res.status(400).json({
      error: 'UnequipFailed',
      reason: r.reason,
      message: r.reason === 'CARD_LOCKED'
        ? '잠금된 카드는 코스메틱을 해제할 수 없습니다.'
        : r.reason === 'CARD_IN_MARKET'
          ? '판매 중인 카드의 코스메틱은 변경할 수 없습니다.'
          : '해제에 실패했습니다.'
    });
    return res.status(200).json({ message: '해제되어 보유함으로 반환되었습니다.' });
  } catch (err) { return fail(res, '해제 처리 실패', err); }
};

// ===== 관리자 =====
export const adminUploadStickerImage = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.file || req.file.size > 5 * 1024 * 1024) {
    return res.status(400).json({ message: '5MB 이하의 스티커 이미지를 선택해 주세요.' });
  }
  let webp: Buffer;
  let still: Buffer | undefined;
  try {
    const image = sharp(req.file.buffer, { limitInputPixels: 25_000_000 });
    const metadata = await image.metadata();
    if (!['jpeg', 'png', 'webp', 'gif'].includes(metadata.format || '')) {
      return res.status(400).json({ message: 'PNG, WebP, JPEG, GIF 이미지를 선택해 주세요.' });
    }
    const frames = metadata.pages || 1;
    if (frames > 180 || metadata.width * (metadata.pageHeight || metadata.height) * frames > 50_000_000) {
      return res.status(400).json({ message: '최대 180프레임, 전체 5천만 화소까지 등록할 수 있습니다.' });
    }
    // Decode a separate first frame so a large inventory never starts hundreds of animations.
    if (frames > 1) {
      still = await image.resize(256, 256, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 90, alphaQuality: 100 }).toBuffer();
      webp = await sharp(req.file.buffer, { animated: true, limitInputPixels: 50_000_000 })
        .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 86, alphaQuality: 100, loop: metadata.loop, delay: metadata.delay }).toBuffer();
      if (webp.length > 5 * 1024 * 1024) {
        return res.status(400).json({ message: '변환한 스티커가 5MB를 넘습니다. 크기나 프레임 수를 줄여 주세요.' });
      }
    } else {
      webp = await image.rotate().resize(640, 640, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 93, alphaQuality: 100 }).toBuffer();
    }
  } catch {
    return res.status(400).json({ message: '이미지의 형식 또는 해상도를 확인해 주세요.' });
  }
  try {
    const directory = path.join(getUploadsDir(), 'stickers');
    const file = crypto.createHash('sha256').update(webp).digest('hex') + '.webp';
    await mkdir(directory, { recursive: true });
    if (still) await writeFile(path.join(directory, file.replace('.webp', '-still.webp')), still);
    await writeFile(path.join(directory, file), webp);
    return res.status(201).json({ image_url: '/uploads/stickers/' + file, animated: !!still });
  } catch (err) { return fail(res, '스티커 이미지 저장 실패', err); }
};

export const adminGetShopItems = async (_req: AuthenticatedRequest, res: Response) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    return res.status(200).json(cardCosmeticItems(await shop.getAllItems()));
  } catch (err) { return fail(res, '상점 관리 목록 조회 실패', err); }
};

export const adminCreateShopItem = async (req: AuthenticatedRequest, res: Response) => {
  const { type, name, description, price, style_json, font_url, font_family, active, purchase_limit, sale_start_at, sale_end_at, limited_total_quantity } = req.body;
  if (!shop.isCardCosmeticType(type) || !name) {
    return res.status(400).json({ error: 'BadRequest', message: '지원하는 코스메틱 종류와 이름이 필요합니다.' });
  }
  if (active !== undefined && typeof active !== 'boolean') {
    return res.status(400).json({ error: 'BadRequest', message: '판매 활성 상태는 boolean 값이어야 합니다.' });
  }
  
  let processedStyleJson = style_json;
  if (style_json) {
    try {
      const parsed = JSON.parse(style_json);
      if (parsed.css && typeof parsed.css === 'string') {
        parsed.css = minifyCss(parsed.css);
      }
      processedStyleJson = JSON.stringify(parsed);
    } catch {
      return res.status(400).json({ error: 'BadRequest', message: '스타일(JSON) 형식이 올바르지 않습니다.' });
    }
  }

  if (type === 'sticker_pack') {
    const stickers = parseStickerPack(processedStyleJson);
    if (!stickers.length || typeof name !== 'string' || !name.trim() || !Number.isSafeInteger(price) || price < 0) {
      return res.status(400).json({ error: 'BadRequest', message: '팩 이름, 가격, 스티커 1~24개의 이름과 이미지, 효과를 확인해 주세요.' });
    }
    processedStyleJson = JSON.stringify({ stickers });
  }

  try {
    await shop.createItem({
      type,
      name,
      description: description ?? null,
      price: Math.max(0, Number(price) || 0),
      style_json: processedStyleJson ?? null,
      font_url: font_url ?? null,
      font_family: font_family ?? null,
      active,
      purchase_limit: Math.max(0, Number(purchase_limit) || 0),
      sale_start_at: sale_start_at || null,
      sale_end_at: sale_end_at || null,
      limited_total_quantity: Math.max(0, Number(limited_total_quantity) || 0),
      sold_quantity: 0
    });
    publishShopUpdated('item_created');
    return res.status(201).json({ message: '아이템이 추가되었습니다.' });
  } catch (err) { return fail(res, '아이템 추가 실패', err); }
};

/** 특정 아이템의 1인 구매 횟수 전체 초기화 */
export const adminResetPurchases = async (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ error: 'BadRequest', message: '아이템 ID가 필요합니다.' });
  try {
    const item = await shop.getItem(id);
    if (!item || !shop.isCardCosmeticType(item.type)) {
      return res.status(404).json({ error: 'NotFound', message: '상점 아이템을 찾을 수 없습니다.' });
    }
    await shop.resetPurchases(id);
    publishShopUpdated('purchases_reset', { itemId: id });
    return res.status(200).json({ message: '해당 아이템의 구매 제한이 초기화되었습니다. (모든 유저 재구매 가능)' });
  } catch (err) { return fail(res, '구매 제한 초기화 실패', err); }
};

export const adminUpdateShopItem = async (req: AuthenticatedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ error: 'BadRequest', message: '아이템 ID가 필요합니다.' });
  
  const updateData = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? { ...req.body } : {};
  const updateKeys = Object.keys(updateData);
  const unknownKeys = updateKeys.filter((key) => !SHOP_ITEM_UPDATE_FIELDS.has(key));
  if (updateKeys.length === 0 || unknownKeys.length > 0) {
    return res.status(400).json({
      error: 'BadRequest',
      message: unknownKeys.length > 0
        ? `지원하지 않는 수정 항목입니다: ${unknownKeys.join(', ')}`
        : '수정할 상점 아이템 항목이 필요합니다.'
    });
  }
  if (updateData.active !== undefined && typeof updateData.active !== 'boolean') {
    return res.status(400).json({ error: 'BadRequest', message: '판매 활성 상태는 boolean 값이어야 합니다.' });
  }
  if (updateData.type !== undefined && !shop.isCardCosmeticType(updateData.type)) {
    return res.status(400).json({ error: 'BadRequest', message: '지원하지 않는 코스메틱 종류입니다.' });
  }
  if (updateData.style_json) {
    try {
      const parsed = JSON.parse(updateData.style_json);
      if (parsed.css && typeof parsed.css === 'string') {
        parsed.css = minifyCss(parsed.css);
      }
      updateData.style_json = JSON.stringify(parsed);
    } catch {
      return res.status(400).json({ error: 'BadRequest', message: '스타일(JSON) 형식이 올바르지 않습니다.' });
    }
  }

  try {
    const item = await shop.getItem(id);
    if (!item || !shop.isCardCosmeticType(item.type)) {
      return res.status(404).json({ error: 'NotFound', message: '상점 아이템을 찾을 수 없습니다.' });
    }
    if (item.type === 'sticker_pack' || updateData.type === 'sticker_pack') {
      if (updateData.type !== undefined && updateData.type !== item.type) {
        return res.status(400).json({ error: 'BadRequest', message: '스티커 팩은 다른 상품 종류로 변경할 수 없습니다.' });
      }
      if ((updateData.price !== undefined && (!Number.isSafeInteger(updateData.price) || updateData.price < 0))
        || (updateData.name !== undefined && (typeof updateData.name !== 'string' || !updateData.name.trim()))) {
        return res.status(400).json({ error: 'BadRequest', message: '팩 이름과 가격을 확인해 주세요.' });
      }
      if (updateData.style_json !== undefined) {
        const stickers = parseStickerPack(updateData.style_json);
        const ids = new Set(parseStickerPack(item.style_json).map(s => s.id));
        if (!stickers.length || stickers.length !== ids.size || stickers.some(s => !ids.has(s.id))) {
          return res.status(400).json({ error: 'BadRequest', message: '기존 팩의 스티커 구성은 유지해 주세요. 스티커별 이름, 이미지, 효과는 수정할 수 있습니다.' });
        }
        updateData.style_json = JSON.stringify({ stickers });
      }
    }
    await shop.updateItem(id, updateData);
    publishShopUpdated('item_updated', { itemId: id });
    return res.status(200).json({ message: '아이템이 수정되었습니다.' });
  } catch (err) {
    if (isShopItemNotFoundError(err)) {
      return res.status(404).json({ error: 'NotFound', message: '상점 아이템을 찾을 수 없습니다.' });
    }
    return fail(res, '아이템 수정 실패', err);
  }
};
