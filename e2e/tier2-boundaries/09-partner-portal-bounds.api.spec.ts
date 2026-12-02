import { expect, test } from '@playwright/test';
import {
  assertErrorEnvelope,
  createAnonymousClient,
  createApprovedTestVenue,
  driveBookingToConfirmed,
  expectStatus,
  extractId,
  extractList,
  extractVenue,
  findCheongjuVenue,
  findVenuesByPartner,
  loginAs,
} from '../helpers/api';
import {
  buildAppendix1VenuePayload,
  submitCompleteBooking,
} from '../helpers/fixtures';
import {
  allocateDate,
  allocateWeekWindow,
  uniqueTag,
} from '../helpers/slotAllocator';

test.describe('Tier 2 Boundaries — Partner Portal Venue CRUD, Schedules & Analytics (F-18, F-19, F-20)', () => {
  test('T2-F18-01: Appendix 1 POST /api/partner/venues rejects payloads omitting required basic/facility fields', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const requiredFields = [
      'nameKo',
      'roadAddress',
      'venueType',
      'totalSeats',
      'stageWidthM',
      'dressingRoomCount',
    ] as const;

    try {
      for (const field of requiredFields) {
        const payload = buildAppendix1VenuePayload({
          nameKo: `필수누락_${field}_${uniqueTag('t2f1801')}`,
        });
        delete payload[field];

        const res = await partner1.createPartnerVenue(payload);
        assertErrorEnvelope(
          res,
          [400, 422],
          `T2-F18-01 missing required field ${field}`,
        );
      }
    } finally {
      await partner1.dispose();
    }
  });

  test('T2-F18-02: Appendix 1 POST /api/partner/venues rejects payloads omitting baseRates, ancillaryFees, or restrictions', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const requiredSections = [
      'baseRates',
      'ancillaryFees',
      'restrictions',
    ] as const;

    try {
      for (const section of requiredSections) {
        const payload = buildAppendix1VenuePayload({
          nameKo: `단가누락_${section}_${uniqueTag('t2f1802')}`,
        });
        delete payload[section];

        const res = await partner1.createPartnerVenue(payload);
        assertErrorEnvelope(
          res,
          [400, 422],
          `T2-F18-02 missing required section ${section}`,
        );
      }
    } finally {
      await partner1.dispose();
    }
  });

  test('T2-F18-03: POST /api/partner/venues rejects zero/negative seats, negative dimensions, and out-of-range coordinates', async () => {
    const { client: partner1 } = await loginAs('partner1');
    try {
      const invalidCases: Array<{ label: string; overrides: Record<string, unknown> }> = [
        { label: 'totalSeats=0', overrides: { totalSeats: 0 } },
        { label: 'totalSeats=-100', overrides: { totalSeats: -100 } },
        { label: 'stageWidthM=-5', overrides: { stageWidthM: -5 } },
        { label: 'latitude=999', overrides: { latitude: 999 } },
      ];

      for (const c of invalidCases) {
        const res = await partner1.createPartnerVenue(
          buildAppendix1VenuePayload(c.overrides),
        );
        assertErrorEnvelope(res, [400, 422], `T2-F18-03 invalid ${c.label}`);
      }
    } finally {
      await partner1.dispose();
    }
  });

  test('T2-F18-04: EC-19 unapproved partner_pending cannot expose venues publicly (403 or hidden PENDING)', async () => {
    const { client: pendingPartner } = await loginAs('partnerPending');
    const anon = await createAnonymousClient();
    try {
      const uniqueName = `미승인파트너홀_${uniqueTag('t2f1804')}`;
      const createRes = await pendingPartner.createPartnerVenue(
        buildAppendix1VenuePayload({ nameKo: uniqueName }),
      );

      if (createRes.status === 403) {
        assertErrorEnvelope(createRes, 403, 'T2-F18-04 pending partner blocked');
      } else {
        expectStatus(createRes, [200, 201], 'T2-F18-04 pending partner creates PENDING venue');
        const createdVenue = extractVenue(createRes.body);
        const venueId = extractId(createRes.body);
        expect(
          String(createdVenue.approvalStatus ?? createdVenue.approval_status),
        ).toBe('PENDING');

        // Must be 100% hidden from public search, map, and direct detail
        const searchRes = await anon.getVenues({ q: uniqueName });
        expectStatus(searchRes, 200, 'T2-F18-04 public search');
        expect(extractList(searchRes.body, 'items')).toHaveLength(0);

        const mapRes = await anon.getVenuesMap({ region: 'CHUNGCHEONG' });
        expectStatus(mapRes, 200, 'T2-F18-04 public map');
        const pinIds = extractList(mapRes.body, 'pins').map((p) => extractId(p));
        expect(pinIds).not.toContain(venueId);

        assertErrorEnvelope(
          await anon.getVenue(venueId),
          [403, 404],
          'T2-F18-04 public direct detail',
        );
      }
    } finally {
      await pendingPartner.dispose();
      await anon.dispose();
    }
  });

  test('T2-F18-05: EC-18 cross-tenant partner2 edit and planner1 partner-portal access return strict 403', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const { client: partner2 } = await loginAs('partner2');
    const { client: planner1 } = await loginAs('planner1');

    try {
      const p1Venues = await findVenuesByPartner(partner1);
      expect(p1Venues.length).toBeGreaterThan(0);
      const p1VenueId = extractId(p1Venues[0]);

      assertErrorEnvelope(
        await partner2.updatePartnerVenue(
          p1VenueId,
          buildAppendix1VenuePayload({ nameKo: '타파트너무단수정시도' }),
        ),
        403,
        'T2-F18-05 partner2 IDOR PUT /api/partner/venues/:id',
      );

      assertErrorEnvelope(
        await planner1.listPartnerVenues(),
        403,
        'T2-F18-05 planner1 GET /api/partner/venues',
      );

      assertErrorEnvelope(
        await planner1.createPartnerVenue(buildAppendix1VenuePayload()),
        403,
        'T2-F18-05 planner1 POST /api/partner/venues',
      );
    } finally {
      await partner1.dispose();
      await partner2.dispose();
      await planner1.dispose();
    }
  });

  test('T2-F18-06: A-02 partner venue creation derives exact seatTier at 299 (SMALL), 300/999 (MEDIUM), 1000 (LARGE)', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const cases = [
      { seats: 299, breakdown: { '1F': 299 }, expected: 'SMALL' },
      { seats: 300, breakdown: { '1F': 300 }, expected: 'MEDIUM' },
      { seats: 999, breakdown: { '1F': 600, '2F': 399 }, expected: 'MEDIUM' },
      { seats: 1000, breakdown: { '1F': 600, '2F': 400 }, expected: 'LARGE' },
    ] as const;

    try {
      for (const c of cases) {
        const res = await partner1.createPartnerVenue(
          buildAppendix1VenuePayload({
            nameKo: `티어경계_${c.seats}_${uniqueTag('t2f1806')}`,
            totalSeats: c.seats,
            seatFloorBreakdown: c.breakdown,
          }),
        );
        expectStatus(res, [200, 201], `T2-F18-06 create ${c.seats} seats`);
        const venue = extractVenue(res.body);
        expect(String(venue.seatTier ?? venue.seat_tier)).toBe(c.expected);
      }
    } finally {
      await partner1.dispose();
    }
  });

  test('T2-F19-01: EC-15 partner cannot overwrite CONFIRMED external booking slot with HOUSE_EVENT or MAINTENANCE (409)', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 57, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const confirmed = await driveBookingToConfirmed({
        plannerClient: planner1,
        partnerClient: partner1,
        venueId,
        slotDate,
        timeSlot: 'EVENING',
      });
      expect(confirmed.booking.status).toBe('CONFIRMED');

      assertErrorEnvelope(
        await partner1.updateVenueSchedule(venueId, {
          date: slotDate,
          timeSlot: 'EVENING',
          blockType: 'HOUSE_EVENT',
          title: '확정 슬롯 덮어쓰기 시도',
        }),
        409,
        'T2-F19-01 HOUSE_EVENT over CONFIRMED',
      );

      assertErrorEnvelope(
        await partner1.updateVenueSchedule(venueId, {
          date: slotDate,
          timeSlot: 'EVENING',
          blockType: 'MAINTENANCE',
          title: '확정 슬롯 점검 덮어쓰기 시도',
        }),
        409,
        'T2-F19-01 MAINTENANCE over CONFIRMED',
      );

      const availRes = await partner1.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availRes, 200, 'T2-F19-01 verify CONFIRMED slot intact');
      const slot = availRes.body.days.find((d) => d.date === slotDate)?.slots
        .EVENING;
      expect(slot?.status).toBe('OCCUPIED');
      expect(String(slot?.blockSource ?? '')).toContain('CONFIRMED');
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F19-02: EC-15 blocking a slot with active PENDING booking either guards with 409 or returns warning without deleting app', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 58, 'WEEKDAY');
    let venueId = '';
    let blockedSucceeded = false;

    try {
      const cheongju = await findCheongjuVenue(planner1);
      venueId = extractId(cheongju);

      const bookingRes = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(bookingRes, 201, 'T2-F19-02 create PENDING booking');
      const bookingId = extractId(bookingRes.body);

      const blockRes = await partner1.updateVenueSchedule(venueId, {
        date: slotDate,
        timeSlot: 'AFTERNOON',
        blockType: 'HOUSE_EVENT',
        title: '대기 신청 존재 슬롯 차단 테스트',
      });

      if (blockRes.status === 409) {
        assertErrorEnvelope(blockRes, 409, 'T2-F19-02 409 guard on PENDING slot');
      } else {
        expectStatus(blockRes, 200, 'T2-F19-02 200 warning mode on PENDING slot');
        blockedSucceeded = true;
        const body = blockRes.body as Record<string, unknown>;
        const pendingCount = Number(
          body.pendingCount ??
            body.pendingApplicationsCount ??
            (Array.isArray(body.pendingApplications)
              ? body.pendingApplications.length
              : 0),
        );
        const hasWarning =
          Boolean(body.warning ?? body.warnings) ||
          pendingCount >= 1 ||
          /warning|pending|대기/i.test(blockRes.rawText);
        expect(hasWarning).toBe(true);
      }

      // Pending application must NEVER be silently deleted
      const checkBooking = await planner1.getBooking(bookingId);
      expectStatus(checkBooking, 200, 'T2-F19-02 pending application still exists');
    } finally {
      if (blockedSucceeded && venueId) {
        await partner1.updateVenueSchedule(venueId, {
          date: slotDate,
          timeSlot: 'AFTERNOON',
          blockType: 'OPEN',
        });
      }
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F19-03: PUT /api/partner/venues/:id/schedules rejects invalid blockType, timeSlot, and date', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const validDate = allocateDate('T2', 59, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(partner1);
      const venueId = extractId(cheongju);

      assertErrorEnvelope(
        await partner1.updateVenueSchedule(venueId, {
          date: validDate,
          timeSlot: 'MORNING',
          blockType: 'PARTY',
        }),
        [400, 422],
        'T2-F19-03 invalid blockType=PARTY',
      );

      assertErrorEnvelope(
        await partner1.updateVenueSchedule(venueId, {
          date: validDate,
          timeSlot: 'NOON',
          blockType: 'HOUSE_EVENT',
        }),
        [400, 422],
        'T2-F19-03 invalid timeSlot=NOON',
      );

      assertErrorEnvelope(
        await partner1.updateVenueSchedule(venueId, {
          date: '2028-99-99',
          timeSlot: 'MORNING',
          blockType: 'HOUSE_EVENT',
        }),
        [400, 422],
        'T2-F19-03 invalid date=2028-99-99',
      );
    } finally {
      await partner1.dispose();
    }
  });

  test('T2-F19-04: EC-18 partner2 and planner1 cannot mutate partner1 venue schedule (strict 403)', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const { client: partner2 } = await loginAs('partner2');
    const { client: planner1 } = await loginAs('planner1');
    const slotDate = allocateDate('T2', 60, 'WEEKDAY');

    try {
      const p1Venues = await findVenuesByPartner(partner1);
      expect(p1Venues.length).toBeGreaterThan(0);
      const p1VenueId = extractId(p1Venues[0]);

      assertErrorEnvelope(
        await partner2.updateVenueSchedule(p1VenueId, {
          date: slotDate,
          timeSlot: 'MORNING',
          blockType: 'HOUSE_EVENT',
          title: '타파트너 일정 변조 시도',
        }),
        403,
        'T2-F19-04 partner2 IDOR schedule update',
      );

      assertErrorEnvelope(
        await planner1.updateVenueSchedule(p1VenueId, {
          date: slotDate,
          timeSlot: 'MORNING',
          blockType: 'HOUSE_EVENT',
          title: '기획자 일정 변조 시도',
        }),
        403,
        'T2-F19-04 planner1 schedule update',
      );
    } finally {
      await partner1.dispose();
      await partner2.dispose();
      await planner1.dispose();
    }
  });

  test('T2-F19-05: EC-15 partner cannot force-OPEN a slot OCCUPIED by a CONFIRMED booking (strict 409)', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 61, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const confirmed = await driveBookingToConfirmed({
        plannerClient: planner1,
        partnerClient: partner1,
        venueId,
        slotDate,
        timeSlot: 'EVENING',
      });
      expect(confirmed.booking.status).toBe('CONFIRMED');

      assertErrorEnvelope(
        await partner1.updateVenueSchedule(venueId, {
          date: slotDate,
          timeSlot: 'EVENING',
          blockType: 'OPEN',
        }),
        409,
        'T2-F19-05 force OPEN on CONFIRMED slot',
      );

      const availRes = await partner1.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availRes, 200, 'T2-F19-05 verify slot remains OCCUPIED');
      expect(
        availRes.body.days.find((d) => d.date === slotDate)?.slots.EVENING
          .status,
      ).toBe('OCCUPIED');
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F20-01: EC-16 fresh venue with 0 bookings returns zero-safe finite occupancy percentages and zero revenue', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const win = allocateWeekWindow('T2', 1);

    try {
      const createRes = await partner1.createPartnerVenue(
        buildAppendix1VenuePayload({
          nameKo: `무가동통계홀_${uniqueTag('t2f2001')}`,
        }),
      );
      expectStatus(createRes, [200, 201], 'T2-F20-01 create fresh venue');
      const venueId = extractId(createRes.body);

      const analyticsRes = await partner1.getPartnerAnalytics({
        venueId,
        from: win.startDate,
        to: win.endDate,
      });
      expectStatus(analyticsRes, 200, 'T2-F20-01 zero-booking partner analytics');

      const { occupancy, revenue } = analyticsRes.body;
      expect(occupancy.totalPct).toBe(0);
      expect(occupancy.externalRentalPct).toBe(0);
      expect(occupancy.houseEventPct).toBe(0);
      for (const n of [
        occupancy.totalPct,
        occupancy.externalRentalPct,
        occupancy.houseEventPct,
        revenue.totalKrw,
      ]) {
        expect(Number.isFinite(n)).toBe(true);
        expect(Number.isNaN(n)).toBe(false);
      }
      expect(revenue.totalKrw).toBe(0);
    } finally {
      await partner1.dispose();
    }
  });

  test('T2-F20-02: EC-16 sole approved venue in sparse region returns peerCount=0 and insufficientPeers=true', async () => {
    const { client: admin } = await loginAs('admin');
    const { client: partner1 } = await loginAs('partner1');
    const win = allocateWeekWindow('T2', 2);
    const zoneCode = `SPARSE_ZONE_${Date.now().toString(36).toUpperCase()}`;
    let regionId: string | null = null;
    let venueId: string | null = null;

    try {
      const regRes = await admin.createAdminRegion({
        code: zoneCode,
        nameKo: `희소권역_${zoneCode}`,
        nameEn: `Sparse Zone ${zoneCode}`,
        displayOrder: 98,
      });
      expectStatus(regRes, [200, 201], 'T2-F20-02 create SPARSE_ZONE');
      regionId = extractId(regRes.body);

      const created = await createApprovedTestVenue(partner1, admin, {
        nameKo: `희소단독공연장_${uniqueTag('t2f2002')}`,
        regionCode: zoneCode,
      });
      venueId = created.venueId;

      const analyticsRes = await partner1.getPartnerAnalytics({
        venueId,
        from: win.startDate,
        to: win.endDate,
      });
      expectStatus(analyticsRes, 200, 'T2-F20-02 sparse peer analytics');

      const { peerViews } = analyticsRes.body;
      expect(peerViews.peerCount).toBe(0);
      expect(peerViews.insufficientPeers).toBe(true);
      expect(JSON.stringify(peerViews)).not.toContain('NaN');
      expect(JSON.stringify(peerViews)).not.toContain('Infinity');
    } finally {
      if (venueId) {
        await admin.approveVenue(venueId, {
          status: 'SUSPENDED',
          reason: 'T2-F20-02 cleanup',
        });
      }
      if (regionId) {
        await admin.deleteAdminRegion(regionId);
      }
      await admin.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F20-03: EC-18 partner2 and planner1 accessing partner1 venue analytics receive strict 403', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const { client: partner2 } = await loginAs('partner2');
    const { client: planner1 } = await loginAs('planner1');

    try {
      const p1Venues = await findVenuesByPartner(partner1);
      expect(p1Venues.length).toBeGreaterThan(0);
      const p1VenueId = extractId(p1Venues[0]);

      assertErrorEnvelope(
        await partner2.getPartnerAnalytics({ venueId: p1VenueId }),
        403,
        'T2-F20-03 partner2 IDOR partner analytics',
      );
      assertErrorEnvelope(
        await planner1.getPartnerAnalytics({ venueId: p1VenueId }),
        403,
        'T2-F20-03 planner1 partner analytics',
      );
    } finally {
      await partner1.dispose();
      await partner2.dispose();
      await planner1.dispose();
    }
  });

  test('T2-F20-04: GET /api/partner/analytics rejects inverted date range (400/422) and nonexistent venueId (403/404)', async () => {
    const { client: partner1 } = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(partner1);
      const venueId = extractId(cheongju);

      assertErrorEnvelope(
        await partner1.getPartnerAnalytics({
          venueId,
          from: '2028-05-10',
          to: '2028-05-01',
        }),
        [400, 422],
        'T2-F20-04 inverted analytics range',
      );

      assertErrorEnvelope(
        await partner1.getPartnerAnalytics({
          venueId: 'nonexistent-venue-999999',
        }),
        [403, 404],
        'T2-F20-04 nonexistent venueId',
      );
    } finally {
      await partner1.dispose();
    }
  });

  test('T2-F20-05: EC-19 unapproved PENDING venue in same sparse region does NOT count as a regional peer', async () => {
    const { client: admin } = await loginAs('admin');
    const { client: partner1 } = await loginAs('partner1');
    const win = allocateWeekWindow('T2', 3);
    const zoneCode = `SPARSE_PEND_${Date.now().toString(36).toUpperCase()}`;
    let regionId: string | null = null;
    let approvedVenueId: string | null = null;
    let pendingVenueId: string | null = null;

    try {
      const regRes = await admin.createAdminRegion({
        code: zoneCode,
        nameKo: `미승인피어검증_${zoneCode}`,
        nameEn: `Sparse Pending ${zoneCode}`,
        displayOrder: 97,
      });
      expectStatus(regRes, [200, 201], 'T2-F20-05 create sparse region');
      regionId = extractId(regRes.body);

      const approved = await createApprovedTestVenue(partner1, admin, {
        nameKo: `승인단독공연장_${uniqueTag('t2f2005a')}`,
        regionCode: zoneCode,
      });
      approvedVenueId = approved.venueId;

      // Register 2nd venue in same region, leave PENDING (unapproved)
      const pendingRes = await partner1.createPartnerVenue(
        buildAppendix1VenuePayload({
          nameKo: `미승인피어후보_${uniqueTag('t2f2005b')}`,
          regionCode: zoneCode as 'CHUNGCHEONG',
        }),
      );
      expectStatus(pendingRes, [200, 201], 'T2-F20-05 create 2nd PENDING venue');
      pendingVenueId = extractId(pendingRes.body);

      const analyticsRes = await partner1.getPartnerAnalytics({
        venueId: approvedVenueId,
        from: win.startDate,
        to: win.endDate,
      });
      expectStatus(analyticsRes, 200, 'T2-F20-05 peer views analytics');
      expect(analyticsRes.body.peerViews.peerCount).toBe(0);
      expect(analyticsRes.body.peerViews.insufficientPeers).toBe(true);
    } finally {
      if (approvedVenueId) {
        await admin.approveVenue(approvedVenueId, {
          status: 'SUSPENDED',
          reason: 'T2-F20-05 cleanup',
        });
      }
      if (pendingVenueId) {
        await admin.approveVenue(pendingVenueId, {
          status: 'REJECTED',
          reason: 'T2-F20-05 cleanup',
        });
      }
      if (regionId) {
        await admin.deleteAdminRegion(regionId);
      }
      await admin.dispose();
      await partner1.dispose();
    }
  });
});
