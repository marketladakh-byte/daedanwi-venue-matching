import { describe, expect, it } from 'vitest';
import {
  TIME_SLOTS,
  calculateBookingPrice,
  deriveFullDayStatus,
  deriveSeatTier,
  deriveSlotStatus,
  expandTimeSlot,
  expandTimeSlots,
  isDayAvailableForMapCount,
  resolveDayType,
  resolveSlotBaseRate,
  slotsOverlap,
  type TimeSlot,
  type VenueBaseRateDTO,
} from '../index.js';

describe('slotMath — atomic expansion, overlap matrix, 3-state derivation & seat tiers', () => {
  it('expands all 5 slot types and preserves canonical order on multi-slot expansion', () => {
    expect(expandTimeSlot('MORNING')).toEqual(['MORNING']);
    expect(expandTimeSlot('AFTERNOON')).toEqual(['AFTERNOON']);
    expect(expandTimeSlot('EVENING')).toEqual(['EVENING']);
    expect(expandTimeSlot('LATE_NIGHT_SETUP')).toEqual(['LATE_NIGHT_SETUP']);
    expect(expandTimeSlot('FULL_DAY')).toEqual(['MORNING', 'AFTERNOON', 'EVENING']);

    expect(expandTimeSlots(['LATE_NIGHT_SETUP', 'FULL_DAY', 'MORNING'])).toEqual([
      'MORNING',
      'AFTERNOON',
      'EVENING',
      'LATE_NIGHT_SETUP',
    ]);
  });

  it('satisfies full 5x5 slotsOverlap matrix (FULL_DAY overlaps core 3, never LATE_NIGHT_SETUP)', () => {
    const expected: Record<TimeSlot, Record<TimeSlot, boolean>> = {
      MORNING: {
        MORNING: true,
        AFTERNOON: false,
        EVENING: false,
        LATE_NIGHT_SETUP: false,
        FULL_DAY: true,
      },
      AFTERNOON: {
        MORNING: false,
        AFTERNOON: true,
        EVENING: false,
        LATE_NIGHT_SETUP: false,
        FULL_DAY: true,
      },
      EVENING: {
        MORNING: false,
        AFTERNOON: false,
        EVENING: true,
        LATE_NIGHT_SETUP: false,
        FULL_DAY: true,
      },
      LATE_NIGHT_SETUP: {
        MORNING: false,
        AFTERNOON: false,
        EVENING: false,
        LATE_NIGHT_SETUP: true,
        FULL_DAY: false,
      },
      FULL_DAY: {
        MORNING: true,
        AFTERNOON: true,
        EVENING: true,
        LATE_NIGHT_SETUP: false,
        FULL_DAY: true,
      },
    };

    for (const a of TIME_SLOTS) {
      for (const b of TIME_SLOTS) {
        expect(slotsOverlap(a, b)).toBe(expected[a][b]);
      }
    }
  });

  it('derives atomic and FULL_DAY statuses and map monthly availability accurately', () => {
    expect(deriveSlotStatus({ isBlocked: false, hasConfirmedBooking: false, activeApplicationCount: 0 })).toBe('AVAILABLE');
    expect(deriveSlotStatus({ isBlocked: false, hasConfirmedBooking: false, activeApplicationCount: 2 })).toBe('PENDING');
    expect(deriveSlotStatus({ isBlocked: true, hasConfirmedBooking: false, activeApplicationCount: 0 })).toBe('OCCUPIED');
    expect(deriveSlotStatus({ isBlocked: false, hasConfirmedBooking: true, activeApplicationCount: 1 })).toBe('OCCUPIED');

    expect(deriveFullDayStatus('AVAILABLE', 'AVAILABLE', 'AVAILABLE')).toBe('AVAILABLE');
    expect(deriveFullDayStatus('AVAILABLE', 'PENDING', 'AVAILABLE')).toBe('PENDING');
    expect(deriveFullDayStatus('PENDING', 'OCCUPIED', 'AVAILABLE')).toBe('OCCUPIED');

    expect(isDayAvailableForMapCount({ morning: 'OCCUPIED', afternoon: 'OCCUPIED', evening: 'AVAILABLE' })).toBe(true);
    expect(isDayAvailableForMapCount({ morning: 'OCCUPIED', afternoon: 'PENDING', evening: 'OCCUPIED' })).toBe(false);
  });

  it('enforces seat tier boundaries (299/300/999/1000) and rejects invalid counts', () => {
    expect(deriveSeatTier(1)).toBe('SMALL');
    expect(deriveSeatTier(299)).toBe('SMALL');
    expect(deriveSeatTier(300)).toBe('MEDIUM');
    expect(deriveSeatTier(999)).toBe('MEDIUM');
    expect(deriveSeatTier(1000)).toBe('LARGE');
    expect(deriveSeatTier(1493)).toBe('LARGE');
    expect(() => deriveSeatTier(0)).toThrow(RangeError);
    expect(() => deriveSeatTier(-50)).toThrow(RangeError);
    expect(() => deriveSeatTier(Number.NaN)).toThrow(RangeError);
  });
});

describe('pricing — weekday/weekend/holiday rates, FULL_DAY fallback, VAT & deposit math', () => {
  const sampleRates: VenueBaseRateDTO[] = [
    { dayType: 'WEEKDAY', timeSlot: 'MORNING', priceKrw: 500_000 },
    { dayType: 'WEEKDAY', timeSlot: 'AFTERNOON', priceKrw: 800_000 },
    { dayType: 'WEEKDAY', timeSlot: 'EVENING', priceKrw: 1_200_000 },
    { dayType: 'WEEKEND', timeSlot: 'MORNING', priceKrw: 650_000 },
    { dayType: 'WEEKEND', timeSlot: 'AFTERNOON', priceKrw: 1_050_000 },
    { dayType: 'WEEKEND', timeSlot: 'EVENING', priceKrw: 1_550_000 },
  ];

  it('treats weekends and mid-week Korean public holidays as WEEKEND pricing', () => {
    const holidays = new Set(['2026-05-05']); // Tuesday Children's Day
    expect(resolveDayType('2026-05-04', holidays)).toBe('WEEKDAY'); // Mon
    expect(resolveDayType('2026-05-05', holidays)).toBe('WEEKEND'); // Tue holiday
    expect(resolveDayType('2026-05-09', holidays)).toBe('WEEKEND'); // Sat
    expect(resolveDayType('2026-05-10', holidays)).toBe('WEEKEND'); // Sun
  });

  it('uses explicit FULL_DAY rate when present and falls back to sum of 3 core slots otherwise', () => {
    // Fallback sum: 500k + 800k + 1200k = 2,500,000
    expect(resolveSlotBaseRate(sampleRates, 'WEEKDAY', 'FULL_DAY')).toBe(2_500_000);

    // Explicit discounted FULL_DAY rate
    const withFullDay: VenueBaseRateDTO[] = [
      ...sampleRates,
      { dayType: 'WEEKDAY', timeSlot: 'FULL_DAY', priceKrw: 2_200_000 },
    ];
    expect(resolveSlotBaseRate(withFullDay, 'WEEKDAY', 'FULL_DAY')).toBe(2_200_000);

    // Missing LATE_NIGHT_SETUP throws clearly
    expect(() => resolveSlotBaseRate(sampleRates, 'WEEKDAY', 'LATE_NIGHT_SETUP')).toThrow();
  });

  it('calculates itemized subtotal, 10% VAT, 30% deposit, and exact deposit + balance === total', () => {
    const holidays = new Set(['2026-10-09']); // Friday Hangul Day
    const breakdown = calculateBookingPrice({
      baseRates: sampleRates,
      slots: [
        { slotDate: '2026-10-08', timeSlot: 'EVENING' }, // Thu WEEKDAY = 1,200,000
        { slotDate: '2026-10-09', timeSlot: 'EVENING' }, // Fri holiday WEEKEND = 1,550,000
      ],
      ancillaryItems: [
        { itemName: '냉난방', unitPriceKrw: 150_000, quantity: 3 }, // 450,000
        { itemName: '특수조명', unitPriceKrw: 333_333, quantity: 1 }, // odd number to verify rounding
      ],
      holidays,
    });

    expect(breakdown.baseFeeKrw).toBe(2_750_000);
    expect(breakdown.ancillaryFeeKrw).toBe(783_333);
    expect(breakdown.subtotalKrw).toBe(3_533_333);
    expect(breakdown.vatKrw).toBe(Math.round(3_533_333 * 0.1));
    expect(breakdown.totalFeeKrw).toBe(breakdown.subtotalKrw + breakdown.vatKrw);
    expect(breakdown.depositFeeKrw).toBe(Math.round(breakdown.totalFeeKrw * 0.3));
    expect(breakdown.depositFeeKrw + breakdown.balanceFeeKrw).toBe(breakdown.totalFeeKrw);
  });
});
