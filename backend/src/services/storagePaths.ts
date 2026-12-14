import fs from 'fs';
import path from 'path';

const projectRoot = path.resolve(__dirname, '../../..');

const resolveStoragePath = (configuredValue: string | undefined, fallback: string, root = projectRoot): string =>
  path.resolve(root, configuredValue?.trim() || fallback);

export const getSqliteDbPath = (): string =>
  resolveStoragePath(process.env.SQLITE_DB_PATH, 'local.sqlite');

export const getUploadsDir = (root = projectRoot): string =>
  resolveStoragePath(process.env.UPLOADS_DIR, 'public/uploads', root);

// Existing installations keep their images. Fresh installations need no write
// access to the parent of the public upload mount. Custom volumes stay together.
function defaultContestDir(root: string) {
  const legacy = path.join(root, 'public/uploads-contest-private');
  const current = path.join(root, 'uploads-contest-private');
  return fs.existsSync(current) || !fs.existsSync(legacy) ? current : legacy;
}

const contestDir = defaultContestDir(projectRoot);
export function getContestImagesDir(root = projectRoot): string {
  const uploads = getUploadsDir(root);
  if (uploads !== path.join(root, 'public/uploads')) return uploads + '-contest-private';
  return root === projectRoot ? contestDir : defaultContestDir(root);
}

export const ensureParentDirectory = (filePath: string): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
};

export const ensureDirectory = (dirPath: string): void => {
  fs.mkdirSync(dirPath, { recursive: true });
};
