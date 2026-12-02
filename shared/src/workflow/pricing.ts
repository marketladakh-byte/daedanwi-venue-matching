import { CORE_ATOMIC_TIME_SLOTS, type TimeSlot } from '../types/schedule.js';
import type { DayType, VenueBaseRateDTO } from '../types/venue.js';
import { isKoreanHoliday, isKoreanWeekend } from './businessDays.js';

export function resolveDayType(
  dateStr: string,
  holidays?: ReadonlySet<string> | readonly string[],
): DayType {
  if (isKoreanWeekend(dateStr) || isKoreanHoliday(dateStr, holidays)) {
    return 'WEEKEND';
  }
  return 'WEEKDAY';
}

export function resolveSlotBaseRate(
  baseRates: readonly VenueBaseRateDTO[],
  dayType: DayType,
  timeSlot: TimeSlot,
): number {
  const exact = baseRates.find(
    (rate) => rate.dayType === dayType && rate.timeSlot === timeSlot,
  );
  if (exact !== undefined) {
    return exact.priceKrw;
  }

  if (timeSlot === 'FULL_DAY') {
    let sum = 0;
    for (const coreSlot of CORE_ATOMIC_TIME_SLOTS) {
      const coreRate = baseRates.find(
        (rate) => rate.dayType === dayType && rate.timeSlot === coreSlot,
      );
      if (coreRate === undefined) {
        throw new Error(
          `Missing required base rate for dayType='${dayType}', timeSlot='${coreSlot}' (needed for FULL_DAY fallback)`,
        );
      }
      sum += coreRate.priceKrw;
    }
    return sum;
  }

  throw new Error(`Missing required base rate for dayType='${dayType}', timeSlot='${timeSlot}'`);
}

export interface BookingPriceSlotInput {
  slotDate: string;
  timeSlot: TimeSlot;
}

export interface BookingPriceAncillaryInput {
  itemName?: string;
  unitPriceKrw: number;
  quantity: number;
}

export interface CalculateBookingPriceInput {
  baseRates: readonly VenueBaseRateDTO[];
  slots: readonly BookingPriceSlotInput[];
  ancillaryItems?: readonly BookingPriceAncillaryInput[];
  holidays?: ReadonlySet<string> | readonly string[];
  vatRate?: number;
  depositRate?: number;
}

export interface BookingPriceBreakdown {
  baseFeeKrw: number;
  ancillaryFeeKrw: number;
  subtotalKrw: number;
  vatKrw: number;
  totalFeeKrw: number;
  depositFeeKrw: number;
  balanceFeeKrw: number;
  slotBreakdown: Array<{
    slotDate: string;
    dayType: DayType;
    timeSlot: TimeSlot;
    priceKrw: number;
  }>;
  ancillaryBreakdown: Array<{
    itemName?: string;
    unitPriceKrw: number;
    quantity: number;
    lineTotalKrw: number;
  }>;
}

export function calculateBookingPrice(input: CalculateBookingPriceInput): BookingPriceBreakdown {
  const vatRate = input.vatRate ?? 0.1;
  const depositRate = input.depositRate ?? 0.3;

  if (!Number.isFinite(vatRate) || vatRate < 0) {
    throw new RangeError(`vatRate must be a non-negative finite number, received: ${vatRate}`);
  }
  if (!Number.isFinite(depositRate) || depositRate < 0 || depositRate > 1) {
    throw new RangeError(`depositRate must be between 0 and 1, received: ${depositRate}`);
  }

  let baseFeeKrw = 0;
  const slotBreakdown: BookingPriceBreakdown['slotBreakdown'] = [];

  for (const slot of input.slots) {
    const dayType = resolveDayType(slot.slotDate, input.holidays);
    const priceKrw = resolveSlotBaseRate(input.baseRates, dayType, slot.timeSlot);
    baseFeeKrw += priceKrw;
    slotBreakdown.push({
      slotDate: slot.slotDate,
      dayType,
      timeSlot: slot.timeSlot,
      priceKrw,
    });
  }

  let ancillaryFeeKrw = 0;
  const ancillaryBreakdown: BookingPriceBreakdown['ancillaryBreakdown'] = [];

  for (const item of input.ancillaryItems ?? []) {
    if (!Number.isFinite(item.unitPriceKrw) || item.unitPriceKrw < 0) {
      throw new RangeError(`unitPriceKrw must be non-negative, received: ${item.unitPriceKrw}`);
    }
    if (!Number.isFinite(item.quantity) || item.quantity < 0) {
      throw new RangeError(`quantity must be non-negative, received: ${item.quantity}`);
    }
    const lineTotalKrw = Math.round(item.unitPriceKrw * item.quantity);
    ancillaryFeeKrw += lineTotalKrw;
    ancillaryBreakdown.push({
      itemName: item.itemName,
      unitPriceKrw: item.unitPriceKrw,
      quantity: item.quantity,
      lineTotalKrw,
    });
  }

  const subtotalKrw = baseFeeKrw + ancillaryFeeKrw;
  const vatKrw = Math.round(subtotalKrw * vatRate);
  const totalFeeKrw = subtotalKrw + vatKrw;
  const depositFeeKrw = Math.round(totalFeeKrw * depositRate);
  const balanceFeeKrw = totalFeeKrw - depositFeeKrw;

  return {
    baseFeeKrw,
    ancillaryFeeKrw,
    subtotalKrw,
    vatKrw,
    totalFeeKrw,
    depositFeeKrw,
    balanceFeeKrw,
    slotBreakdown,
    ancillaryBreakdown,
  };
}
