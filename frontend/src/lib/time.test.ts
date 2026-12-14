import { expect, it } from 'vitest';
import { parseAppDate, parseNotificationDate } from './time';

it('알림의 시간대 없는 SQL 시각은 UTC로 해석하고 명시된 시간대는 유지합니다', () => {
  const instant = '2026-12-14T19:00:00.000Z';
  for (const value of ['2026-12-14 19:00:00', '2026-12-15T04:00:00+09:00', instant]) {
    expect(parseNotificationDate(value)?.toISOString()).toBe(instant);
  }
  expect(parseAppDate('2026-12-15 04:00:00')?.toISOString()).toBe(instant);
  expect(parseNotificationDate('invalid')).toBeNull();
});
