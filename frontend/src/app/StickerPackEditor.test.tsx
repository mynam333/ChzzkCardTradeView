import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { StickerPackEditor } from './StickerPackEditor';
import { StickerSheet } from './StickerPackDialog';

vi.mock('@/lib/api', () => ({ API_BASE_URL: '/api' }));
vi.mock('@/lib/stickers', () => import('../lib/stickers'));

const image = { id: 'moon', name: '달', image_url: '/api/contests/test/images/owner/moon.webp', animated: true };
const callbacks = { setUploading: vi.fn(), onChange: vi.fn() };

it('omits the entire effect picker from contest entries and keeps animated artwork labeled', () => {
  const html = renderToStaticMarkup(<StickerPackEditor {...callbacks} editing={false}
    contest={{ limit: 3, uploadPath: '/contests/test/images' }} stickers={[image]} />);
  expect(html).not.toMatch(/<select|효과|홀로그램/);
  for (const label of ['스티커 이름', '스티커 이미지 교체', '스티커 삭제']) expect(html).toContain(label);
  const sheet = renderToStaticMarkup(<StickerSheet stickers={[image]} />);
  expect(sheet).toContain('움짤');
  expect(sheet).not.toMatch(/움짤 · |기본|data-effect/);
});

it('keeps the selected effect and preview in the shop editor', () => {
  const stickers = [{ ...image, image_url: '/uploads/stickers/moon.webp', effect: 'hologram' as const }];
  const html = renderToStaticMarkup(<StickerPackEditor {...callbacks} editing stickers={stickers} />);
  expect(html).toContain('1번째 스티커 효과');
  expect(html).toContain('data-effect="hologram"');
  const sheet = renderToStaticMarkup(<StickerSheet stickers={stickers} />);
  expect(sheet).toContain('움짤 · 홀로그램');
});
