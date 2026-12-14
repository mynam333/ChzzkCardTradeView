import type { Request, Response } from 'express';
import { getStickerDrawer, getStickersByCard, saveCardStickers } from '../services/cardStickers';
import { clearUserCardsInFlight } from './playController';

export const getMyStickers = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    res.set('Cache-Control', 'private, no-store');
    return res.status(200).json(await getStickerDrawer(userId));
  } catch (err) {
    console.error('[Stickers] 서랍 조회 실패', err);
    return res.status(500).json({ message: '스티커를 불러오지 못했습니다.' });
  }
};

export const updateCardStickers = async (req: Request, res: Response) => {
  const userId = (req as any).user?.id;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const cardId = Number(req.params.card_id);
  try {
    const result = await saveCardStickers(userId, cardId, req.body?.stickers, req.body?.expected);
    if (result.ok) {
      clearUserCardsInFlight(userId);
      return res.status(200).json({ stickers: result.stickers });
    }
    const error = result.reason;
    if (error === 'INVALID_LAYOUT') {
      return res.status(400).json({ error, message: '스티커 개수와 편집 값을 확인해 주세요.' });
    }
    if (error === 'CARD_NOT_FOUND') {
      return res.status(404).json({ error, message: '보유 중인 카드를 찾을 수 없습니다.' });
    }
    const message = {
      STALE_LAYOUT: '다른 창에서 카드가 변경되어 최신 배치를 불러왔습니다.',
      STICKER_IN_USE: '다른 카드에 붙인 스티커입니다. 먼저 회수해 주세요.',
      STICKER_NOT_OWNED: '보유하지 않은 스티커가 있습니다. 서랍을 다시 열어 주세요.'
    }[error];
    const current = await getStickersByCard(userId, cardId);
    return res.status(409).json({ error, message, stickers: current.get(cardId) || [] });
  } catch (err) {
    console.error('[Stickers] 배치 저장 실패', err);
    return res.status(500).json({ message: '스티커 배치를 저장하지 못했습니다. 다시 시도해 주세요.' });
  }
};
