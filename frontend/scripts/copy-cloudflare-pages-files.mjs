import { copyFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'out');
const files = ['_redirects'];

if (existsSync(outDir)) {
  // The client prefetches /contests/__next.contests.__PAGE__.txt while the
  // static export puts __PAGE__.txt one directory below that segment.
  for (const route of readdirSync(outDir, { withFileTypes: true })) {
    if (!route.isDirectory()) continue;
    const segment = join(outDir, route.name, '__next.' + route.name);
    const page = join(segment, '__PAGE__.txt');
    const prefetch = segment + '.__PAGE__.txt';
    if (existsSync(page) && !existsSync(prefetch)) copyFileSync(page, prefetch);
  }
  for (const file of files) {
    const source = join(root, 'public', file);
    const target = join(outDir, file);
    if (!existsSync(source)) {
      if (existsSync(target)) unlinkSync(target);
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
  }
}
