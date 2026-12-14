import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { adminUploadStickerImage } from '../controllers/shopController';
import { parseStickerPack, STICKER_EFFECTS } from '../services/stickerPack';

const design = {
  id: 'star', name: '별', effect: 'stardust',
  image_url: '/uploads/stickers/' + 'a'.repeat(64) + '.webp'
};

describe('sticker sheets', () => {
  it('preserves the design and animation flag, rejects untrusted images, duplicate IDs and unknown effects', () => {
    const stickers = STICKER_EFFECTS.map(effect => ({ ...design, id: effect, effect, animated: true }));
    expect(parseStickerPack(JSON.stringify({ stickers }))).toEqual(stickers);
    for (const invalid of [[design, design], [{ ...design, image_url: 'https://outside.example/file' }],
      [{ ...design, effect: undefined }], [{ ...design, effect: 'other' }], [{ ...design, id: 'x/y' }], [{ ...design, name: '  ' }],
      Array.from({ length: 25 }, (_, i) => ({ ...design, id: String(i) }))]) {
      expect(parseStickerPack({ stickers: invalid })).toEqual([]);
    }
  });
});

describe('sticker image conversion', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'sticker-test-'));
    vi.stubEnv('UPLOADS_DIR', dir);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });
  async function upload(buffer: Buffer) {
    const response = {
      code: 0, body: { animated: false, image_url: '' },
      status(code: number) { this.code = code; return this; },
      json(data: { animated: boolean; image_url: string }) { this.body = data; }
    };
    await adminUploadStickerImage({ file: { buffer, size: buffer.length } } as any, response as any);
    return response;
  }

  it.each(['gif', 'webp'] as const)('preserves transparent %s frames and timing with a separate still preview', async format => {
    const pixels = Buffer.alloc(8 * 8 * 4 * 2);
    pixels.fill(255, 0, 16);
    pixels.fill(255, 256 + 32, 256 + 48);
    const input = await sharp(pixels, { raw: { width: 8, height: 16, pageHeight: 8, channels: 4 } })
      [format]({ delay: [120, 280], loop: 0 }).toBuffer();
    const result = await upload(input);
    expect(result.code).toBe(201);
    expect(result.body.animated).toBe(true);
    const output = path.join(dir, 'stickers', path.basename(result.body.image_url));
    expect(await sharp(await readFile(output), { animated: true }).metadata()).toMatchObject({
      format: 'webp', pages: 2, pageHeight: 8, delay: [120, 280], loop: 0, hasAlpha: true
    });
    expect(await sharp(await readFile(output.replace('.webp', '-still.webp'))).metadata()).toMatchObject({
      format: 'webp', width: 8, height: 8, hasAlpha: true
    });
  });

  it('limits static images, preserves aspect ratio, and refuses malformed or oversized uploads', async () => {
    expect((await upload(Buffer.from('invalid'))).code).toBe(400);
    expect((await upload(Buffer.alloc(5 * 1024 * 1024 + 1))).code).toBe(400);
    const png = await sharp({ create: { width: 800, height: 400, channels: 4, background: '#f003' } }).png().toBuffer();
    const result = await upload(png);
    expect(result.code).toBe(201);
    expect(result.body.animated).toBe(false);
    const file = path.basename(result.body.image_url);
    expect(await readdir(path.join(dir, 'stickers'))).toEqual([file]);
    expect(await sharp(await readFile(path.join(dir, 'stickers', file))).metadata()).toMatchObject({ width: 640, height: 320, hasAlpha: true });
  });
});
