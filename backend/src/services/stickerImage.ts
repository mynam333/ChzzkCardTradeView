import sharp from 'sharp';

export const STICKER_FILE_LIMIT = 5 * 1024 * 1024;

export async function convertStickerImage(file: Express.Multer.File | undefined): Promise<
  { webp: Buffer; still?: Buffer } | { message: string }
> {
  if (!file || file.size > STICKER_FILE_LIMIT) {
    return { message: '5MB 이하의 스티커 이미지를 선택해 주세요.' };
  }
  let webp: Buffer;
  let still: Buffer | undefined;
  try {
    const image = sharp(file.buffer, { limitInputPixels: 25_000_000 });
    const metadata = await image.metadata();
    if (!['jpeg', 'png', 'webp', 'gif'].includes(metadata.format || '')) {
      return { message: 'PNG, WebP, JPEG, GIF 이미지를 선택해 주세요.' };
    }
    const frames = metadata.pages || 1;
    if (frames > 180 || metadata.width * (metadata.pageHeight || metadata.height) * frames > 50_000_000) {
      return { message: '최대 180프레임, 전체 5천만 화소까지 등록할 수 있습니다.' };
    }
    // Decode a separate first frame so a large inventory never starts hundreds of animations.
    if (frames > 1) {
      still = await image.resize(256, 256, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 90, alphaQuality: 100 }).toBuffer();
      webp = await sharp(file.buffer, { animated: true, limitInputPixels: 50_000_000 })
        .resize(480, 480, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 86, alphaQuality: 100, loop: metadata.loop, delay: metadata.delay }).toBuffer();
      if (webp.length > STICKER_FILE_LIMIT) {
        return { message: '변환한 스티커가 5MB를 넘습니다. 크기나 프레임 수를 줄여 주세요.' };
      }
    } else {
      webp = await image.rotate().resize(640, 640, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 93, alphaQuality: 100 }).toBuffer();
    }
  } catch {
    return { message: '이미지의 형식 또는 해상도를 확인해 주세요.' };
  }
  return { webp, still };
}
