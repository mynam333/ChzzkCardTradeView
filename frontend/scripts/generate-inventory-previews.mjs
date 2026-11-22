// node --experimental-strip-types frontend/scripts/generate-inventory-previews.mjs <shop-catalog.json>
// Input is an array of shop items containing type and style_json.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import sharp from 'sharp';
import { inventoryImageSlots, stripSvgSmilAnimationsInCss } from '../src/lib/cosmeticSvg.ts';

const input = process.argv[2];
if (!input) throw new Error('Pass the path to a shop catalog JSON file.');
const items = JSON.parse(await readFile(input, 'utf8'));
const directory = new URL('../public/inventory-previews/', import.meta.url);
await mkdir(directory, { recursive: true });
const catalog = {};
const digest = value => createHash('sha256').update(value).digest('hex');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  for (const item of items) {
    if (!['border', 'name_effect'].includes(item.type) || !item.style_json) continue;
    const { class: key, css } = JSON.parse(item.style_json);
    if (!key || !css) continue;
    const images = [];
    for (const [url, slots] of inventoryImageSlots(stripSvgSmilAnimationsInCss(css))) {
      const png = await page.evaluate(async src => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const scale = 768 / Math.max(image.naturalWidth, image.naturalHeight);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png').split(',')[1];
      }, url);
      const bytes = await sharp(Buffer.from(png, 'base64')).webp({ lossless: true }).toBuffer();
      const filename = digest(bytes).slice(0, 32) + '.webp';
      await writeFile(new URL(filename, directory), bytes);
      for (const slot of slots) images[slot] = filename;
    }
    if (images.length) catalog[key.trim()] = { sha256: digest(css), length: css.length, images };
  }
} finally {
  await browser.close();
}
const entries = Object.fromEntries(Object.entries(catalog).sort(([a], [b]) => a.localeCompare(b, 'en')));
await writeFile(new URL('../src/lib/inventoryPreviewCatalog.json', import.meta.url), JSON.stringify(entries, null, 2) + '\n');
