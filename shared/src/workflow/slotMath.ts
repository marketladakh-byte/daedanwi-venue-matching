import {
  ATOMIC_TIME_SLOTS,
  CORE_ATOMIC_TIME_SLOTS,
  type AtomicTimeSlot,
  type SlotStatus,
  type TimeSlot,
} from '../types/schedule.js';
import type { SeatTier } from '../types/venue.js';

export function expandTimeSlot(slot: TimeSlot): AtomicTimeSlot[] {
  if (slot === 'FULL_DAY') {
    return [...CORE_ATOMIC_TIME_SLOTS];
  }
  return [slot];
}

export function expandTimeSlots(slots: readonly TimeSlot[]): AtomicTimeSlot[] {
  const unique = new Set<AtomicTimeSlot>();
  for (const slot of slots) {
    for (const atomic of expandTimeSlot(slot)) {
      unique.add(atomic);
    }
  }
  return ATOMIC_TIME_SLOTS.filter((slot) => unique.has(slot));
}

export function slotsOverlap(a: TimeSlot, b: TimeSlot): boolean {
  const setA = new Set(expandTimeSlot(a));
  for (const atomic of expandTimeSlot(b)) {
    if (setA.has(atomic)) {
      return true;
    }
  }
  return false;
}

export interface DeriveSlotStatusInput {
  isBlocked: boolean;
  hasConfirmedBooking: boolean;
  activeApplicationCount: number;
}

export function deriveSlotStatus(input: DeriveSlotStatusInput): SlotStatus {
  if (input.isBlocked || input.hasConfirmedBooking) {
    return 'OCCUPIED';
  }
  if (input.activeApplicationCount > 0) {
    return 'PENDING';
  }
  return 'AVAILABLE';
}

export function deriveFullDayStatus(
  morning: SlotStatus,
  afternoon: SlotStatus,
  evening: SlotStatus,
): SlotStatus {
  if (morning === 'OCCUPIED' || afternoon === 'OCCUPIED' || evening === 'OCCUPIED') {
    return 'OCCUPIED';
  }
  if (morning === 'PENDING' || afternoon === 'PENDING' || evening === 'PENDING') {
    return 'PENDING';
  }
  return 'AVAILABLE';
}

export function deriveSeatTier(totalSeats: number): SeatTier {
  if (!Number.isFinite(totalSeats) || totalSeats <= 0) {
    throw new RangeError(`totalSeats must be a positive finite number, received: ${totalSeats}`);
  }
  if (totalSeats < 300) {
    return 'SMALL';
  }
  if (totalSeats < 1000) {
    return 'MEDIUM';
  }
  return 'LARGE';
}

export function isDayAvailableForMapCount(slots: {
  morning: SlotStatus;
  afternoon: SlotStatus;
  evening: SlotStatus;
}): boolean {
  return (
    slots.morning === 'AVAILABLE' ||
    slots.afternoon === 'AVAILABLE' ||
    slots.evening === 'AVAILABLE'
  );
}
