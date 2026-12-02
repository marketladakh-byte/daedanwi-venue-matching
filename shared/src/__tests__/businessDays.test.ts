import { describe, expect, it } from 'vitest';
import {
  addCalendarDays,
  addKoreanBusinessDays,
  getKstDayOfWeek,
  isKoreanBusinessDay,
  isKoreanHoliday,
  isKoreanWeekend,
  isValidDateString,
  toKstDateString,
} from '../index.js';

describe('businessDays — KST-pure Korean business-day calculator', () => {
  it('validates real calendar dates and rejects impossible ones', () => {
    expect(isValidDateString('2026-02-28')).toBe(true);
    expect(isValidDateString('2024-02-29')).toBe(true);
    expect(isValidDateString('2026-02-29')).toBe(false);
    expect(isValidDateString('2026-02-30')).toBe(false);
    expect(isValidDateString('2026-13-01')).toBe(false);
  });

  it('converts UTC timestamps across KST midnight accurately', () => {
    // 2026-06-01T14:59:59Z === 2026-06-01 23:59:59 KST
    expect(toKstDateString('2026-06-01T14:59:59Z')).toBe('2026-06-01');
    // 2026-06-01T16:00:00Z === 2026-06-02 01:00:00 KST
    expect(toKstDateString('2026-06-01T16:00:00Z')).toBe('2026-06-02');
    expect(toKstDateString(new Date('2026-06-01T16:00:00Z'))).toBe('2026-06-02');
  });

  it('adds business days across normal weekdays with exact 23:59:59+09:00 / 14:59:59.000Z cutoff', () => {
    // 2026-12-01 is Tuesday -> +3 business days = 2026-12-04 (Friday)
    expect(getKstDayOfWeek('2026-12-01')).toBe(2);
    const result = addKoreanBusinessDays('2026-12-01', 3);
    expect(result.dateStr).toBe('2026-12-04');
    expect(result.kstIso).toBe('2026-12-04T23:59:59+09:00');
    expect(result.utcIso).toBe('2026-12-04T14:59:59.000Z');
  });

  it('skips weekends (Friday + 1 = Monday, Friday + 3 = Wednesday)', () => {
    // 2026-12-04 is Friday
    expect(addKoreanBusinessDays('2026-12-04', 1).dateStr).toBe('2026-12-07');
    expect(addKoreanBusinessDays('2026-12-04', 3).dateStr).toBe('2026-12-09');
  });

  it('skips Friday + weekend + Monday substitute holiday (EC-07)', () => {
    // 2026-02-27 (Fri), 2026-02-28 (Sat), 2026-03-01 (Sun Samiljeol), 2026-03-02 (Mon Substitute Holiday)
    const holidays = new Set(['2026-03-01', '2026-03-02']);
    expect(isKoreanWeekend('2026-02-28')).toBe(true);
    expect(isKoreanHoliday('2026-03-02', holidays)).toBe(true);
    expect(isKoreanBusinessDay('2026-03-02', holidays)).toBe(false);

    // +3 business days from Friday 2026-02-27 -> Tue 03-03 (1), Wed 03-04 (2), Thu 03-05 (3)
    const res = addKoreanBusinessDays('2026-02-27', 3, holidays);
    expect(res.dateStr).toBe('2026-03-05');
  });

  it('handles starting on a Saturday, Sunday, or holiday and spans Seollal / Chuseok / Year boundary', () => {
    // Starting on Saturday 2026-02-14 with Seollal 2026-02-16..18 (Mon-Wed)
    const seollal = ['2026-02-16', '2026-02-17', '2026-02-18'];
    // Business days after Sat 02-14: Thu 02-19 (1), Fri 02-20 (2), Mon 02-23 (3)
    expect(addKoreanBusinessDays('2026-02-14', 3, seollal).dateStr).toBe('2026-02-23');

    // Chuseok 2026: Thu 09-24, Fri 09-25, Sat 09-26
    const chuseok = ['2026-09-24', '2026-09-25', '2026-09-26'];
    // Wed 09-23 + 2 business days -> Mon 09-28 (1), Tue 09-29 (2)
    expect(addKoreanBusinessDays('2026-09-23', 2, chuseok).dateStr).toBe('2026-09-29');

    // Year boundary: Wed 2025-12-31 + 2 business days with 2026-01-01 New Year's Day
    // Fri 2026-01-02 (1), Mon 2026-01-05 (2)
    expect(addKoreanBusinessDays('2025-12-31', 2, ['2026-01-01']).dateStr).toBe('2026-01-05');
  });

  it('handles businessDays = 0 and rejects negative or fractional businessDays', () => {
    expect(addKoreanBusinessDays('2026-12-01', 0).dateStr).toBe('2026-12-01');
    expect(addCalendarDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(() => addKoreanBusinessDays('2026-12-01', -1)).toThrow(RangeError);
    expect(() => addKoreanBusinessDays('2026-12-01', 1.5)).toThrow(RangeError);
    expect(() => addKoreanBusinessDays('2026-02-30', 3)).toThrow(RangeError);
  });
});
