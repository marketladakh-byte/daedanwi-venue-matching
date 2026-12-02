import type { AtomicTimeSlot, SlotCellDTO, SlotStatus, TimeSlot } from './schedule.js';
import type { VenueSummaryDTO } from './venue.js';

export interface TourPlanStopDTO {
  id: number;
  tourPlanId: number;
  venueId: number;
  venueNameKo?: string;
  regionCode?: string;
  subRegion?: string;
  stopOrder: number;
  slotDate: string;
  timeSlot: TimeSlot;
  linkedBookingId: number | null;
  notes: string | null;
  currentStatus?: SlotStatus;
}

export interface TourPlanDTO {
  id: number;
  plannerId: number;
  title: string;
  description: string | null;
  startDate: string | null;
  endDate: string | null;
  stops: TourPlanStopDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface TourConflictDTO {
  date: string;
  timeSlot: AtomicTimeSlot;
  stopIds: number[];
  venueIds: number[];
  message: string;
}

export interface TourUnavailableStopDTO {
  stopId: number;
  venueId: number;
  venueNameKo: string;
  slotDate: string;
  timeSlot: TimeSlot;
  currentStatus: SlotStatus;
  reason: string;
}

export interface TourPlanCompareResponse {
  plan: TourPlanDTO;
  stops: TourPlanStopDTO[];
  venues: VenueSummaryDTO[];
  dates: string[];
  grid: Record<string, Record<string, Record<TimeSlot, SlotCellDTO>>>;
  conflicts: TourConflictDTO[];
  unavailableStops: TourUnavailableStopDTO[];
  estimatedTotalKrw: number;
}
