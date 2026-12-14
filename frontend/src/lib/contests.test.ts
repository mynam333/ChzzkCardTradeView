import { describe, expect, it } from 'vitest';
import { selectContest } from './contests';

describe('공모전 선택', () => {
  const items = [
    { id: 'previous', phase: 'published', closed_at: 42 },
    { id: 'current', phase: 'submission', closed_at: null },
    { id: 'review', phase: 'review', closed_at: null },
  ] as const;

  it('일반 진입 시 접수나 투표 중인 공모전을 우선합니다', () => {
    expect(selectContest(items, null)).toBe('current');
    expect(selectContest([items[0], { id: 'vote', phase: 'voting', closed_at: null }], null)).toBe('vote');
    expect(selectContest([items[0]], null)).toBe('previous');
    expect(selectContest([], null)).toBeUndefined();
  });

  it('다음 접수 예정보다 아직 닫지 않은 공모전을 먼저 엽니다', () => {
    const future = { id: 'next', phase: 'upcoming', closed_at: null } as const;
    const announced = { id: 'announced', phase: 'published', closed_at: null } as const;
    expect(selectContest([future, items[0], announced], null)).toBe('announced');
    expect(selectContest([future, items[0], items[2]], null)).toBe('review');
    expect(selectContest([future, items[0], announced], 'previous')).toBe('previous');
  });

  it('같은 목록에서도 URL에 지정한 심사 또는 발표 대상이 우선합니다', () => {
    expect(selectContest(items, 'review')).toBe('review');
    expect(selectContest(items, 'previous')).toBe('previous');
  });

  it('존재하지 않거나 비어 있는 ID로는 다른 공모전을 열지 않습니다', () => {
    expect(selectContest(items, 'missing')).toBeUndefined();
    expect(selectContest(items, '')).toBeUndefined();
  });
});
