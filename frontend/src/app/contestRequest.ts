import { apiFetch } from '@/lib/api';

export async function contestRequest<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await apiFetch(path, { cache: 'no-store', ...options })
    .catch(() => { throw new Error('공모전 서버에 연결하지 못했습니다.'); });
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null) throw new Error(data?.message || '공모전 정보를 불러오지 못했습니다.');
  return data;
}
