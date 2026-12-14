import { createHash } from 'node:crypto';
import { mkdir, readdir, rm, rmdir, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getContestImagesDir } from './storagePaths';
import { parseStickerRows, type StickerDefinition } from './stickerPack';

const contestIdPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const ownerPattern = /^[a-f0-9]{64}$/;
const imagePattern = /^[a-f0-9]{64}\.webp$/;
const variantPattern = /^[a-f0-9]{64}(?:-still)?\.webp$/;
const draftGraceMs = 60 * 60 * 1000;
const stillFile = (file: string) => file.replace(/\.webp$/, '-still.webp');

export function contestOwner(contestId: string, userId: string): string {
  return createHash('sha256').update(contestId + ':' + userId).digest('hex');
}

const imageBase = (contestId: string, owner: string) => '/api/contests/' + contestId + '/images/' + owner + '/';

export function contestImagePath(contestId: string, owner: string, file: string): string | null {
  if (!contestIdPattern.test(contestId) || !ownerPattern.test(owner) || !variantPattern.test(file)) return null;
  return path.join(getContestImagesDir(), contestId, owner, file);
}

async function exists(file: string) {
  const info = await stat(file).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
  });
  return !!info?.isFile() && info.size > 0;
}

// API workers share the same volume. Serialize eviction and submission checks
// for each entrant so a concurrent upload cannot remove a verified file.
async function withAlbumLock<T>(directory: string, action: () => Promise<T>) {
  const lock = path.join(directory, '.writing');
  try {
    await mkdir(lock);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    // Recover if a process died mid-write. Never remove a nonempty directory.
    const info = await stat(lock).catch(() => null);
    if (info && info.mtimeMs < Date.now() - 120_000) await rmdir(lock).catch(() => {});
    return null;
  }
  try { return await action(); }
  finally { await rmdir(lock); }
}

export async function verifyContestStickers(contestId: string, userId: string, stickers: unknown): Promise<StickerDefinition[] | null> {
  if (!contestIdPattern.test(contestId)) return null;
  const owner = contestOwner(contestId, userId);
  const base = imageBase(contestId, owner);
  const rows = parseStickerRows(stickers, value =>
    typeof value === 'string' && value.startsWith(base) && imagePattern.test(value.slice(base.length)));
  if (!rows.length) return null;

  const directory = path.join(getContestImagesDir(), contestId, owner);
  return withAlbumLock(directory, async () => {
    const now = new Date();
    const verified = await Promise.all(rows.map(async row => {
      const file = path.join(directory, row.image_url.slice(base.length));
      if (!(await exists(file))) return false;
      // Protect a draft from eviction while the submission is being persisted.
      await utimes(file, now, now);
      if (await exists(stillFile(file))) row.animated = true;
      else delete row.animated;
      return true;
    }));
    return verified.every(Boolean) ? rows : null;
  });
}

// Keep enough space to replace the entire submitted pack plus four edits.
// Every original is at most 5 MiB, with at most one 256px preview.
async function makeRoom(directory: string, limit: number, submitted: () => Promise<string[]>) {
  const files = (await readdir(directory)).filter(name => imagePattern.test(name));
  const required = files.length - (2 * limit + 4) + 1;
  if (required <= 0) return true;
  const protectedNames = new Set((await submitted()).map(url => path.basename(url)));
  const cutoff = Date.now() - draftGraceMs;
  const ages = await Promise.all(files.filter(file => !protectedNames.has(file)).map(async file => {
    const full = path.join(directory, file);
    return { full, time: (await stat(full)).mtimeMs };
  }));
  const expired = ages.filter(row => row.time < cutoff).sort((a, b) => a.time - b.time);
  if (expired.length < required) return false;
  for (const { full } of expired.slice(0, required)) {
    await rm(full);
    await rm(stillFile(full), { force: true });
  }
  return true;
}

export async function saveContestImage(
  contestId: string, userId: string, image: { webp: Buffer; still?: Buffer },
  limit: number, submitted: () => Promise<string[]>
) {
  const owner = contestOwner(contestId, userId);
  const file = createHash('sha256').update(image.webp).digest('hex') + '.webp';
  const full = contestImagePath(contestId, owner, file);
  if (!full || !Number.isInteger(limit) || limit < 1 || limit > 24) return null;
  const directory = path.dirname(full);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return withAlbumLock(directory, async () => {
    const now = new Date();
    if (await exists(full)) {
      await utimes(full, now, now);
    } else {
      if (!(await makeRoom(directory, limit, submitted))) return null;
      const preview = stillFile(full);
      try {
        if (image.still) await writeFile(preview, image.still, { mode: 0o600 });
        await writeFile(full, image.webp, { mode: 0o600 });
      } catch (err) {
        await rm(full, { force: true });
        if (image.still) await rm(preview, { force: true });
        throw err;
      }
    }
    return { image_url: imageBase(contestId, owner) + file, animated: !!image.still };
  });
}
