import type { BookingStatus, BookingSummaryDTO, PaymentMethod, PaymentStatus } from './booking.js';

export interface SettlementRowDTO {
  bookingId: number;
  applicationNo: string;
  regionCode: string;
  regionNameKo: string;
  venueId: number;
  venueNameKo: string;
  performanceTitle: string;
  slotDates: string[];
  status: BookingStatus;
  baseFeeKrw: number;
  ancillaryFeeKrw: number;
  vatKrw: number;
  totalFeeKrw: number;
  paidAmountKrw: number;
  paymentMethod: PaymentMethod | null;
  paymentStatus: PaymentStatus | null;
  paidAt: string | null;
}

export interface PartnerOccupancyDTO {
  totalPct: number;
  externalRentalPct: number;
  houseEventPct: number;
  occupiedSlots: number;
  externalOccupiedSlots: number;
  houseEventSlots: number;
  totalSlots: number;
}

export interface DailyViewPointDTO {
  date: string;
  count: number;
}

export interface PartnerPeerViewsDTO {
  venueDaily: DailyViewPointDTO[];
  regionalAvgDaily: DailyViewPointDTO[];
  peerCount: number;
  insufficientPeers: boolean;
}

export interface PartnerRevenueDTO {
  baseFeeKrw: number;
  ancillaryFeeKrw: number;
  vatKrw: number;
  totalKrw: number;
  settlements: SettlementRowDTO[];
}

export interface PartnerAnalyticsResponse {
  venueId: number;
  from: string;
  to: string;
  occupancy: PartnerOccupancyDTO;
  peerViews: PartnerPeerViewsDTO;
  revenue: PartnerRevenueDTO;
}

export interface PlannerRegionSummaryDTO {
  regionCode: string;
  regionNameKo: string;
  bookingCount: number;
  confirmedCount: number;
  totalPaidKrw: number;
}

export interface PlannerAnalyticsResponse {
  byRegion: PlannerRegionSummaryDTO[];
  activeBookings: BookingSummaryDTO[];
  totalPaidKrw: number;
  settlements: SettlementRowDTO[];
}

export interface AdminRegionKpiDTO {
  regionCode: string;
  regionNameKo: string;
  venueCount: number;
  approvedVenueCount: number;
  bookingCount: number;
  confirmedCount: number;
  gmvKrw: number;
}

export interface AdminAnalyticsResponse {
  totals: {
    users: number;
    planners: number;
    partners: number;
    pendingPartners: number;
    venues: number;
    approvedVenues: number;
    pendingVenues: number;
    bookings: number;
    confirmedBookings: number;
    gmvKrw: number;
    openCsTickets: number;
  };
  byRegion: AdminRegionKpiDTO[];
}
