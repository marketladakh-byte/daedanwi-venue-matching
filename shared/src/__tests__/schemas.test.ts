import { describe, expect, it } from 'vitest';
import {
  addTourPlanStopSchema,
  bookingTransitionSchema,
  createBookingSchema,
  createCsTicketSchema,
  createRegionSchema,
  createTourPlanSchema,
  createVenueSchema,
  registerSchema,
  updateTourPlanSchema,
  type VenueBaseRateDTO,
} from '../index.js';

function validVenuePayload() {
  const baseRates: VenueBaseRateDTO[] = [
    { dayType: 'WEEKDAY', timeSlot: 'MORNING', priceKrw: 500_000 },
    { dayType: 'WEEKDAY', timeSlot: 'AFTERNOON', priceKrw: 800_000 },
    { dayType: 'WEEKDAY', timeSlot: 'EVENING', priceKrw: 1_200_000 },
    { dayType: 'WEEKEND', timeSlot: 'MORNING', priceKrw: 650_000 },
    { dayType: 'WEEKEND', timeSlot: 'AFTERNOON', priceKrw: 1_050_000 },
    { dayType: 'WEEKEND', timeSlot: 'EVENING', priceKrw: 1_550_000 },
  ];

  return {
    regionZoneId: 2,
    subRegionId: 8,
    nameKo: '청주예술의전당 대공연장',
    nameEn: 'Cheongju Arts Center Grand Hall',
    roadAddress: '충청북도 청주시 서원구 흥덕로 69',
    detailAddress: '대공연장',
    lat: 36.6391,
    lng: 127.4718,
    venueType: 'ARTS_CENTER' as const,
    genres: ['클래식', '뮤지컬'],
    totalSeats: 1493,
    seatFloorBreakdown: { '1층': 980, '2층': 513 },
    hasAccessibleSeats: true,
    wheelchairSeats: 16,
    stageType: 'PROSCENIUM' as const,
    stageWidthM: 18,
    stageDepthM: 16,
    stageHeightM: 22,
    battenCount: 56,
    loadingDockHeightM: 4.2,
    loadingDockWidthM: 3.6,
    hasFreightElevator: true,
    parkingCapacity: 320,
    dressingRoomCount: 10,
    dressingRoomCapacity: 80,
    hasRehearsalRoom: true,
    rehearsalRoomDetail: '대연습실 1실',
    hasLobby: true,
    equipment: [{ category: 'SOUND' as const, name: 'Yamaha PM7', spec: '128ch', quantity: 1 }],
    baseRates,
    ancillaryFees: [
      {
        category: 'HVAC' as const,
        itemName: '냉난방 설비 사용료',
        unitType: 'PER_HOUR' as const,
        unitPriceKrw: 150_000,
        isRequired: false,
      },
    ],
    restrictions: {
      allowLateNightWork: true,
      noiseRestriction: '22시 이후 65dB 이하',
      allowFirePyro: false,
      allowConfetti: false,
      allowFoodBeverage: false,
      rentalPolicyText: '승인 후 3영업일 내 계약 및 결제 완료',
    },
  };
}

describe('schemas — Appendix 1 venue, auth, booking, tourPlan & admin Zod validation', () => {
  describe('venue.schema (Appendix 1: 10 required vs 2 optional sections)', () => {
    it('accepts full Appendix 1 payload and also accepts omitting BOTH optional sections', () => {
      expect(createVenueSchema.safeParse(validVenuePayload()).success).toBe(true);

      const withoutOptional: Record<string, unknown> = { ...validVenuePayload() };
      delete withoutOptional.loadingDockHeightM;
      delete withoutOptional.loadingDockWidthM;
      delete withoutOptional.hasFreightElevator;
      delete withoutOptional.parkingCapacity;
      delete withoutOptional.equipment;
      const parsed = createVenueSchema.safeParse(withoutOptional);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.equipment).toEqual([]);
      }
    });

    it('rejects omitting each of the 10 required sections individually', () => {
      const requiredFieldRemovals: Array<{ label: string; keys: string[] }> = [
        { label: '1. Region', keys: ['regionZoneId', 'subRegionId'] },
        { label: '2. Name', keys: ['nameKo', 'nameEn'] },
        { label: '3. Address/Coords', keys: ['roadAddress', 'lat', 'lng'] },
        { label: '4. Type/Genres', keys: ['venueType', 'genres'] },
        { label: '5. Seats', keys: ['totalSeats'] },
        { label: '6. Stage dims', keys: ['stageWidthM', 'stageDepthM', 'stageHeightM'] },
        { label: '8. Dressing/Lobby', keys: ['dressingRoomCount', 'hasLobby'] },
        { label: '10. Base rates', keys: ['baseRates'] },
        { label: '11. Ancillary fees', keys: ['ancillaryFees'] },
        { label: '12. Restrictions', keys: ['restrictions'] },
      ];

      for (const removal of requiredFieldRemovals) {
        const payload: Record<string, unknown> = { ...validVenuePayload() };
        for (const k of removal.keys) {
          delete payload[k];
        }
        expect(
          createVenueSchema.safeParse(payload).success,
          `Expected omitting ${removal.label} to fail`,
        ).toBe(false);
      }
    });

    it('rejects out-of-Korea coords, invalid seat/wheelchair math, and duplicate/incomplete baseRates', () => {
      expect(createVenueSchema.safeParse({ ...validVenuePayload(), lat: 45.0 }).success).toBe(false);
      expect(createVenueSchema.safeParse({ ...validVenuePayload(), lng: 140.0 }).success).toBe(false);
      expect(
        createVenueSchema.safeParse({ ...validVenuePayload(), wheelchairSeats: 2000 }).success,
      ).toBe(false);
      expect(
        createVenueSchema.safeParse({
          ...validVenuePayload(),
          hasAccessibleSeats: false,
          wheelchairSeats: 2,
        }).success,
      ).toBe(false);
      expect(
        createVenueSchema.safeParse({
          ...validVenuePayload(),
          seatFloorBreakdown: { '1층': 1000, '2층': 400 }, // 1400 != 1493
        }).success,
      ).toBe(false);

      // Duplicate base rate
      const dupRates = validVenuePayload();
      dupRates.baseRates.push({ dayType: 'WEEKDAY', timeSlot: 'MORNING', priceKrw: 500_000 });
      expect(createVenueSchema.safeParse(dupRates).success).toBe(false);

      // Missing core WEEKEND EVENING (replaced with FULL_DAY so length is still 6)
      const missingCore = validVenuePayload();
      missingCore.baseRates[5] = { dayType: 'WEEKEND', timeSlot: 'FULL_DAY', priceKrw: 2_900_000 };
      expect(createVenueSchema.safeParse(missingCore).success).toBe(false);
    });
  });

  describe('auth.schema', () => {
    it('allows PLANNER and PARTNER registration, strictly rejects ADMIN and weak passwords', () => {
      expect(
        registerSchema.safeParse({
          email: 'Test@Example.kr',
          password: 'Password1!',
          name: '홍길동',
          role: 'PLANNER',
          businessRegNo: '123-45-67890',
        }).success,
      ).toBe(true);

      expect(
        registerSchema.safeParse({
          email: 'partner@example.kr',
          password: 'Password1!',
          name: '김운영',
          role: 'PARTNER',
        }).success,
      ).toBe(true);

      // ADMIN privilege escalation MUST be blocked at schema layer
      expect(
        registerSchema.safeParse({
          email: 'hacker@example.kr',
          password: 'Password1!',
          name: '해커',
          role: 'ADMIN',
        }).success,
      ).toBe(false);

      // Weak password (no digit / too short)
      expect(
        registerSchema.safeParse({
          email: 'a@b.kr',
          password: 'onlyletters',
          name: '테스터',
          role: 'PLANNER',
        }).success,
      ).toBe(false);

      // Invalid businessRegNo
      expect(
        registerSchema.safeParse({
          email: 'a@b.kr',
          password: 'Password1!',
          name: '테스터',
          role: 'PLANNER',
          businessRegNo: '12345',
        }).success,
      ).toBe(false);
    });
  });

  describe('booking, tourPlan & admin schemas', () => {
    it('rejects overlapping booking slots on same date and inverted schedule segments', () => {
      const baseBooking = {
        venueId: 5,
        performanceTitle: '테스트 공연',
        performanceGenre: '클래식',
        hostOrg: '서울문화기획',
        organizerOrg: '서울문화기획',
        organizerContact: '010-1234-5678',
        expectedAudienceCount: 500,
        slots: [{ slotDate: '2026-12-20', timeSlot: 'FULL_DAY' as const }],
        scheduleSegments: [
          {
            phase: 'PERFORMANCE' as const,
            startDatetime: '2026-12-20T19:00:00+09:00',
            endDatetime: '2026-12-20T21:00:00+09:00',
          },
        ],
      };

      expect(createBookingSchema.safeParse(baseBooking).success).toBe(true);

      // FULL_DAY + LATE_NIGHT_SETUP on same date does NOT overlap
      expect(
        createBookingSchema.safeParse({
          ...baseBooking,
          slots: [
            { slotDate: '2026-12-20', timeSlot: 'FULL_DAY' },
            { slotDate: '2026-12-20', timeSlot: 'LATE_NIGHT_SETUP' },
          ],
        }).success,
      ).toBe(true);

      // FULL_DAY + MORNING on same date DOES overlap -> rejected
      expect(
        createBookingSchema.safeParse({
          ...baseBooking,
          slots: [
            { slotDate: '2026-12-20', timeSlot: 'FULL_DAY' },
            { slotDate: '2026-12-20', timeSlot: 'MORNING' },
          ],
        }).success,
      ).toBe(false);

      // Inverted startDatetime >= endDatetime -> rejected
      expect(
        createBookingSchema.safeParse({
          ...baseBooking,
          scheduleSegments: [
            {
              phase: 'SETUP',
              startDatetime: '2026-12-20T15:00:00+09:00',
              endDatetime: '2026-12-20T14:00:00+09:00',
            },
          ],
        }).success,
      ).toBe(false);
    });

    it('enforces transition reason/conditions and tour/admin schemas', () => {
      expect(bookingTransitionSchema.safeParse({ action: 'REJECT', reason: '   ' }).success).toBe(
        false,
      );
      expect(
        bookingTransitionSchema.safeParse({ action: 'CONDITIONAL_APPROVE', conditions: '' })
          .success,
      ).toBe(false);
      expect(
        bookingTransitionSchema.safeParse({
          action: 'CONDITIONAL_APPROVE',
          conditions: '방염필증 제출',
        }).success,
      ).toBe(true);

      expect(createTourPlanSchema.safeParse({ title: '전국투어' }).success).toBe(true);
      expect(updateTourPlanSchema.safeParse({}).success).toBe(false);
      expect(
        addTourPlanStopSchema.safeParse({
          venueId: 1,
          slotDate: '2026-02-30',
          timeSlot: 'EVENING',
        }).success,
      ).toBe(false);

      expect(
        createRegionSchema.safeParse({
          code: 'JEJU_SPECIAL',
          nameKo: '제주특별권',
          centerLat: 33.5,
          centerLng: 126.5,
        }).success,
      ).toBe(true);
      expect(
        createCsTicketSchema.safeParse({
          subject: '문의합니다',
          body: '대관 일정 확인 요청',
        }).success,
      ).toBe(true);
    });
  });
});
