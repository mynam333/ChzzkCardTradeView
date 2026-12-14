import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, utimes } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import express from 'express';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contestImageMultipart, getContestImage, uploadContestImage } from '../controllers/contestImagesController';
import { contestImagePath, contestOwner, saveContestImage, verifyContestStickers } from '../services/contestImages';
import { submitEntry } from '../services/contests';
import { __setSqliteDbForTest } from '../services/db';
import { getContestImagesDir, getUploadsDir } from '../services/storagePaths';

describe('contest images', () => {
  const id = randomUUID();
  const owner = contestOwner(id, 'alice');
  let root: string;
  let server: Server;
  let base: string;
  let db: Database.Database;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'contest-images-'));
    vi.stubEnv('UPLOADS_DIR', path.join(root, 'uploads'));
    db = new Database(':memory:');
    db.exec(readFileSync(path.join(__dirname, '../../../init-db.sql'), 'utf8'));
    __setSqliteDbForTest(db);
    db.prepare(`INSERT INTO sticker_contests
      (id,title,description,submit_start,submit_end,pack_limit,awards_json,created_ms)
      VALUES (?, 'Test', '', 1, ?, 2, '[]', 1)`).run(id, Date.now() + 60000);
    await mkdir(getUploadsDir());
    const app = express();
    app.use('/uploads', express.static(getUploadsDir()));
    app.use((req, _res, next) => {
      const account = req.get('account') || 'alice';
      if (account !== 'anonymous') Object.assign(req, { user: { id: account, role: account === 'admin' ? 'ADMIN' : 'USER' } });
      next();
    });
    app.post('/api/contests/:id/images', contestImageMultipart, uploadContestImage);
    app.get('/api/contests/:id/images/:owner/:file', getContestImage);
    server = await new Promise<Server>(resolve => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Server unavailable');
    base = 'http://127.0.0.1:' + addr.port;
  });

  afterEach(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    __setSqliteDbForTest(null);
    db.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  function upload(bytes: Buffer, extraField = false) {
    const body = new FormData();
    body.append('image', new Blob([new Uint8Array(bytes)], { type: 'image/gif' }), 'art.gif');
    if (extraField) body.append('user', 'spoof');
    return fetch(base + '/api/contests/' + id + '/images', { method: 'POST', body });
  }

  it('keeps private files outside the public mount without abandoning older or custom storage', async () => {
    const custom = getUploadsDir();
    expect(getContestImagesDir()).toBe(custom + '-contest-private');
    vi.stubEnv('UPLOADS_DIR', './public/uploads/');
    await mkdir(getUploadsDir(root), { recursive: true });
    const current = path.join(root, 'uploads-contest-private');
    const legacy = path.join(root, 'public/uploads-contest-private');
    expect(getContestImagesDir(root)).toBe(current);
    await mkdir(legacy);
    expect(getContestImagesDir(root)).toBe(legacy);
    await mkdir(current);
    expect(getContestImagesDir(root)).toBe(current);
    vi.stubEnv('UPLOADS_DIR', 'shared/images/');
    expect(getContestImagesDir(root)).toBe(path.join(root, 'shared/images-contest-private'));
  });

  it('stores both versions privately and checks access on each request', async () => {
    const pixels = Buffer.alloc(2 * 8 * 8 * 4);
    pixels.fill(255, 0, 18);
    pixels.fill(255, 279, 301);
    const gif = await sharp(pixels, { raw: { width: 8, height: 16, pageHeight: 8, channels: 4 } })
      .gif({ delay: [120, 280] }).toBuffer();
    const result = await upload(gif);
    expect(result.status).toBe(201);
    const { image_url, animated } = await result.json() as { image_url: string; animated: boolean };
    expect(animated).toBe(true);
    const preview = image_url.replace('.webp', '-still.webp');
    expect(await readdir(getUploadsDir())).toEqual([]);
    expect((await fetch(base + '/uploads/' + id + '/' + owner + '/' + path.basename(image_url))).status).toBe(404);
    const get = async (account: string, url = image_url) =>
      (await fetch(base + url, { headers: { account } })).status;
    expect(await get('anonymous')).toBe(401);
    expect(await get('bob')).toBe(404);
    const still = await fetch(base + preview);
    expect(still.status).toBe(200);
    expect(still.headers.get('Cache-Control')).toContain('private');
    expect(still.headers.get('Content-Type')).toBe('image/webp');
    const input = [{ id: 'moon', name: '달', image_url }];
    expect(await verifyContestStickers(id, 'alice', input)).toEqual([{ ...input[0], animated: true }]);
    expect(await verifyContestStickers(id, 'alice', [{ ...input[0], effect: 'hologram' }]))
      .toEqual([{ ...input[0], animated: true }]);
    expect(await verifyContestStickers(id, 'bob', input)).toBeNull();
    expect(await verifyContestStickers(id, 'alice', [{ ...input[0], image_url: preview }])).toBeNull();
    expect(await verifyContestStickers(id, 'alice', [...input, ...input])).toBeNull();
    expect(contestImagePath(id, owner, '../' + path.basename(image_url))).toBeNull();
    await submitEntry(id, 'alice', { name: '달', stickers: input, owns_rights: true, agrees_to_use: true });
    expect(await get('admin')).toBe(200);
    expect(await get('bob')).toBe(404);
    db.exec("UPDATE sticker_contest_entries SET status='approved'");
    expect(await get('bob', preview)).toBe(404);
    db.exec('UPDATE sticker_contests SET submit_end=2, vote_start=3');
    expect(await get('bob', preview)).toBe(200);
    db.exec("UPDATE sticker_contest_entries SET status='rejected'");
    expect(await get('bob')).toBe(404);
    db.exec("UPDATE sticker_contest_entries SET status='approved'");
    db.exec("UPDATE sticker_contests SET published_at=6, winners_json='[]'");
    expect(await get('bob')).toBe(404);
    const winner = db.prepare('SELECT id FROM sticker_contest_entries').get() as { id: string };
    db.prepare('UPDATE sticker_contests SET winners_json=?').run(JSON.stringify([{ award_index: 0, entry_id: winner.id }]));
    expect(await get('bob')).toBe(200);
  });

  it('rejects closed contests, malformed images, excess form fields and forged submissions', async () => {
    const invalid = Buffer.from('invalid');
    db.exec('UPDATE sticker_contests SET submit_end=2');
    expect((await upload(invalid)).status).toBe(409);
    db.prepare('UPDATE sticker_contests SET submit_end=?').run(Date.now() + 60000);
    expect((await upload(invalid)).status).toBe(400);
    expect((await upload(invalid, true)).status).toBe(400);
    expect((await upload(Buffer.alloc(5242881))).status).toBe(400);
    const sticker = { id: 'new', name: '달' };
    for (const image_url of ['/uploads/stickers/', '/api/contests/' + id + '/images/' + owner + '/']) {
      expect(await verifyContestStickers(id, 'alice', [{ ...sticker, image_url: image_url + 'a'.repeat(64) + '.webp' }])).toBeNull();
    }
  });

  it('reuses duplicates, never evicts submitted or recent artwork and prunes stale drafts with previews', async () => {
    const submitted: string[] = [];
    const save = (index: number) => saveContestImage(id, 'alice', {
      webp: Buffer.from([index]), still: index === 1 ? Buffer.from([0]) : undefined
    }, 1, async () => submitted);
    const originals: string[] = [];
    for (let index = 0; index < 6; index++) originals.push((await save(index))!.image_url);
    submitted.push(originals[0]);
    expect(await save(6)).toBeNull();
    expect((await save(0))!.image_url).toBe(originals[0]);
    const dir = path.join(getContestImagesDir(), id, owner);
    const old = new Date(Date.now() - 7200000);
    for (const url of originals.slice(0, 2)) await utimes(path.join(dir, path.basename(url)), old, old);
    expect(await save(6)).not.toBeNull();
    const files = await readdir(dir);
    expect(files).toContain(path.basename(originals[0]));
    expect(files).not.toContain(path.basename(originals[1]));
    expect(files).not.toContain(path.basename(originals[1]).replace('.webp', '-still.webp'));
    expect(files).toHaveLength(6);
    const [first] = (await verifyContestStickers(id, 'alice', [
      { id: 'star', name: '별', image_url: submitted[0], animated: true }
    ]))!;
    expect(first.animated).toBeUndefined();
  });
});
