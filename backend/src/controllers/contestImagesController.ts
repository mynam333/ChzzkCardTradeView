import type { NextFunction, Response } from 'express';
import multer from 'multer';
import type { AuthenticatedRequest } from '../middlewares/admin';
import { contestImagePath, contestOwner, saveContestImage } from '../services/contestImages';
import { canReadContestImage, ContestError, contestUploadLimit, submittedContestImages } from '../services/contests';
import { convertStickerImage, STICKER_FILE_LIMIT } from '../services/stickerImage';

const receiveImage = multer({
  storage: multer.memoryStorage(),
  // Busboy emits partsLimit when the threshold is reached, hence 2 for one part.
  limits: { fileSize: STICKER_FILE_LIMIT + 1, files: 1, fields: 0, parts: 2, fieldNestingDepth: 0 },
  fileFilter: (_req, file, done) => done(null, ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.mimetype))
}).single('image');

export function contestImageMultipart(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  receiveImage(req, res, error => {
    if (error || !req.file) return res.status(400).json({
      message: '5MB 이하의 PNG, JPEG, WebP 또는 GIF 파일 한 개를 등록할 수 있습니다.'
    });
    next();
  });
}

// Bound simultaneous Sharp decodes per worker, particularly for multi-frame images.
const decoding = new Set<string>();

export async function uploadContestImage(req: AuthenticatedRequest, res: Response) {
  if (!req.user) return res.status(401).json({ message: '로그인이 필요합니다.' });
  const { id } = req.params;
  const userId = req.user.id;
  if (decoding.has(userId) || decoding.size >= 2) {
    return res.status(429).json({ message: '이미지를 처리 중입니다. 잠시 후 다시 시도해 주세요.' });
  }
  decoding.add(userId);
  try {
    const limit = await contestUploadLimit(id);
    const converted = await convertStickerImage(req.file);
    if ('message' in converted) return res.status(400).json(converted);
    const saved = await saveContestImage(id, userId, converted, limit,
      () => submittedContestImages(id, contestOwner(id, userId)));
    if (!saved) return res.status(429).json({ message: '임시 이미지 등록 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.' });
    return res.status(201).json(saved);
  } catch (err) {
    if (err instanceof ContestError) return res.status(err.status).json({ message: err.message });
    return res.status(500).json({ message: '스티커 이미지를 저장하지 못했습니다.' });
  } finally {
    decoding.delete(userId);
  }
}

export async function getContestImage(req: AuthenticatedRequest, res: Response) {
  res.set('Cache-Control', 'private, no-cache');
  if (!req.user) return res.sendStatus(401);
  const { id, owner, file } = req.params;
  const full = contestImagePath(id, owner, file);
  try {
    if (!full || !await canReadContestImage(id, owner, file, req.user.id, req.user.role === 'ADMIN')) {
      return res.sendStatus(404);
    }
    return res.sendFile(full, { cacheControl: false }, error => {
      if (error && !res.headersSent) res.sendStatus(404);
    });
  } catch {
    return res.sendStatus(500);
  }
}
