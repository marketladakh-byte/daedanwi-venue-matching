import { expect, test } from '@playwright/test';
import {
  ApiClient,
  assertErrorEnvelope,
  createApprovedTestVenue,
  driveBookingToConfirmed,
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  extractVenue,
  findCheongjuVenue,
  findVenuesByPartner,
  loginAs,
  registerFreshUser,
} from '../helpers/api';
import { CHEONGJU_VENUE_NAME, REGION_CODES } from '../helpers/constants';
import {
  assertValidKoreanPdf,
  assertXlsxContent,
  parseAndValidateXlsx,
} from '../helpers/exportValidators';
import {
  buildAppendix1VenuePayload,
  createMinimalPdfBuffer,
} from '../helpers/fixtures';
import {
  allocateCurrentMonthOpenDay,
  allocateWeekWindow,
  uniqueTag,
} from '../helpers/slotAllocator';

function sumDailyViews(rows: Array<Record<string, unknown>>): number {
  return rows.reduce((acc, row) => {
    const val = Number(row.views ?? row.viewCount ?? row.count ?? 0);
    return acc + (Number.isFinite(val) ? val : 0);
  }, 0);
}

test.describe('Tier 3 — Admin Onboarding, Suspension Cache Invalidation, Cross-Endpoint Consistency & Live Analytics', () => {
  test('T3-17: Full Admin Onboarding Pipeline (Pending Partner + Pending Venue -> Hidden -> Approved -> Live in Search, Map, PDF & Schedules)', async () => {
    const clients: ApiClient[] = [];
    try {
      const freshPartner = await registerFreshUser({
        role: 'PARTNER',
        prefix: 't3_17_partner',
        organization: '호남공연장운영단',
      });
      const admin = await loginAs('admin');
      const planner1 = await loginAs('planner1');
      clients.push(freshPartner.client, admin.client, planner1.client);

      const partnerUserId = extractId(freshPartner.user);
      const uniqueVenueName = `광주신규아트센터_${uniqueTag('t317')}`;

      // Admin sees pending partner in GET /api/admin/partners
      const partnersRes = await admin.client.listAdminPartners();
      expectStatus(partnersRes, 200, 'T3-17 listAdminPartners');
      const partnerRows = extractList<Record<string, unknown>>(
        partnersRes.body,
        'partners',
        'users',
        'items',
      );
      const foundPartner = partnerRows.find((u) => extractId(u) === partnerUserId);
      expect(foundPartner, 'Fresh partner must appear in admin partner queue').toBeDefined();

      // Fresh partner creates Appendix 1 venue in HONAM (starts PENDING)
      const venuePayload = buildAppendix1VenuePayload({
        nameKo: uniqueVenueName,
        nameEn: `Gwangju Art Center ${uniqueTag('t317')}`,
        regionCode: 'HONAM',
        sido: '광주광역시',
        sigungu: '서구',
        roadAddress: '광주광역시 서구 상무중앙로 110',
        latitude: 35.1525,
        longitude: 126.8514,
      });

      const createVenueRes = await freshPartner.client.createPartnerVenue(venuePayload);
      expectStatus(createVenueRes, [200, 201], 'T3-17 create pending venue');
      const venueId = extractId(createVenueRes.body);

      // Upload equipment spec PDF
      const pdfUpload = await freshPartner.client.uploadVenueEquipmentPdf(venueId, {
        name: 'gwangju_equipment_spec.pdf',
        mimeType: 'application/pdf',
        buffer: createMinimalPdfBuffer('Gwangju Equipment Spec T3-17'),
      });
      expectStatus(pdfUpload, [200, 201], 'T3-17 upload equipment PDF');

      // EC-19: Before Admin approval, venue MUST be strictly hidden from public Search and Map
      const hiddenSearch = await planner1.client.getVenues({ q: uniqueVenueName });
      expectStatus(hiddenSearch, 200, 'T3-17 hidden search');
      const hiddenItems = extractList<Record<string, unknown>>(
        hiddenSearch.body,
        'items',
      );
      expect(
        hiddenItems.some((v) => extractId(v) === venueId),
        'Pending venue MUST NOT appear in public GET /api/venues',
      ).toBe(false);

      const hiddenMap = await planner1.client.getVenuesMap({ region: 'HONAM' });
      expectStatus(hiddenMap, 200, 'T3-17 hidden map');
      expect(
        (hiddenMap.body.pins ?? []).some((p) => extractId(p) === venueId),
        'Pending venue MUST NOT appear in public GET /api/venues/map',
      ).toBe(false);

      // Admin approves BOTH the partner and the venue
      expectStatus(
        await admin.client.approvePartner(partnerUserId, { status: 'APPROVED' }),
        200,
        'T3-17 approve partner',
      );
      expectStatus(
        await admin.client.approveVenue(venueId, { status: 'APPROVED' }),
        200,
        'T3-17 approve venue',
      );

      // Immediately visible in public Search & Map with accurate monthlyAvailableDays
      const liveSearch = await planner1.client.getVenues({ q: uniqueVenueName });
      expectStatus(liveSearch, 200, 'T3-17 live search');
      const liveItems = extractList<Record<string, unknown>>(
        liveSearch.body,
        'items',
      );
      expect(liveItems.some((v) => extractId(v) === venueId)).toBe(true);

      const liveMap = await planner1.client.getVenuesMap({ region: 'HONAM' });
      expectStatus(liveMap, 200, 'T3-17 live map');
      const livePin = (liveMap.body.pins ?? []).find(
        (p) => extractId(p) === venueId,
      );
      expect(livePin, 'Approved venue must appear on HONAM map immediately').toBeDefined();
      const availDays = Number(
        livePin!.monthlyAvailableDays ?? livePin!.monthly_available_days ?? 0,
      );
      expect(availDays).toBeGreaterThanOrEqual(0);

      // Equipment PDF streams valid %PDF- bytes
      const equipPdfRes = await planner1.client.getVenueEquipmentPdf(venueId);
      expectStatus(equipPdfRes, 200, 'T3-17 download equipment PDF');
      expect(equipPdfRes.buffer?.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      // New partner can block a HOUSE_EVENT date on their approved venue
      const win = allocateWeekWindow('T3', 17);
      const blockDate = win.weekdays[0];
      expectStatus(
        await freshPartner.client.updateVenueSchedule(venueId, {
          date: blockDate,
          timeSlot: 'EVENING',
          blockType: 'HOUSE_EVENT',
          title: '개관기념 자체공연',
        }),
        200,
        'T3-17 partner block HOUSE_EVENT',
      );
      const availCheck = await planner1.client.getVenueAvailability(
        venueId,
        blockDate,
        blockDate,
      );
      expectStatus(availCheck, 200, 'T3-17 availability check');
      const day = (availCheck.body.days ?? []).find((d) => d.date === blockDate);
      expect(day?.slots.EVENING.status).toBe('OCCUPIED');
      expect(day?.slots.EVENING.blockSource).toBe('HOUSE_EVENT');
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-18: Admin Venue Suspension (SUSPENDED) & Re-Approval immediate cache invalidation', async () => {
    const clients: ApiClient[] = [];
    try {
      const partner1 = await loginAs('partner1');
      const admin = await loginAs('admin');
      const planner1 = await loginAs('planner1');
      clients.push(partner1.client, admin.client, planner1.client);

      const venueName = `캐시정지테스트홀_${uniqueTag('t318')}`;
      const { venueId } = await createApprovedTestVenue(
        partner1.client,
        admin.client,
        {
          nameKo: venueName,
          regionCode: 'CHUNGCHEONG',
        },
      );

      // Warm Search & Map caches
      const warmSearch = await planner1.client.getVenues({ q: venueName });
      expectStatus(warmSearch, 200, 'T3-18 warm search');
      expect(
        extractList<Record<string, unknown>>(warmSearch.body, 'items').some(
          (v) => extractId(v) === venueId,
        ),
      ).toBe(true);

      const warmMap = await planner1.client.getVenuesMap({
        region: 'CHUNGCHEONG',
      });
      expectStatus(warmMap, 200, 'T3-18 warm map');
      expect(
        (warmMap.body.pins ?? []).some((p) => extractId(p) === venueId),
      ).toBe(true);

      // Suspend venue -> MUST immediately disappear from BOTH Search and Map (0 stale cache hits)
      expectStatus(
        await admin.client.approveVenue(venueId, {
          status: 'SUSPENDED',
          reason: '안전점검 미필',
        }),
        200,
        'T3-18 suspend venue',
      );

      const suspendedSearch = await planner1.client.getVenues({ q: venueName });
      expectStatus(suspendedSearch, 200, 'T3-18 search after suspend');
      expect(
        extractList<Record<string, unknown>>(suspendedSearch.body, 'items').some(
          (v) => extractId(v) === venueId,
        ),
      ).toBe(false);

      const suspendedMap = await planner1.client.getVenuesMap({
        region: 'CHUNGCHEONG',
      });
      expectStatus(suspendedMap, 200, 'T3-18 map after suspend');
      expect(
        (suspendedMap.body.pins ?? []).some((p) => extractId(p) === venueId),
      ).toBe(false);

      // Re-approve -> MUST immediately reappear in BOTH Search and Map
      expectStatus(
        await admin.client.approveVenue(venueId, { status: 'APPROVED' }),
        200,
        'T3-18 re-approve venue',
      );

      const restoredSearch = await planner1.client.getVenues({ q: venueName });
      expectStatus(restoredSearch, 200, 'T3-18 search after re-approve');
      expect(
        extractList<Record<string, unknown>>(restoredSearch.body, 'items').some(
          (v) => extractId(v) === venueId,
        ),
      ).toBe(true);

      const restoredMap = await planner1.client.getVenuesMap({
        region: 'CHUNGCHEONG',
      });
      expectStatus(restoredMap, 200, 'T3-18 map after re-approve');
      expect(
        (restoredMap.body.pins ?? []).some((p) => extractId(p) === venueId),
      ).toBe(true);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-19: Cross-endpoint cache invalidation consistency (venues, venues/map, availability) after FULL_DAY confirmation', async () => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const partner2 = await loginAs('partner2');
      clients.push(p1.client, partner2.client);

      const p2Venues = await findVenuesByPartner(partner2.client);
      expect(p2Venues.length).toBeGreaterThan(0);
      const venueId = extractId(p2Venues[0]);

      // Use distinct preferredOffset: 2 so current-month day never collides with T3-14 (0) or T4-02 (4)
      const { month, date } = await allocateCurrentMonthOpenDay(
        p1.client,
        venueId,
        { preferredOffset: 2, requireAllCoreSlotsOpen: true },
      );

      // Warm all 3 caches BEFORE confirmation
      const searchBefore = await p1.client.getVenues({
        dateFrom: date,
        dateTo: date,
        limit: 100,
      });
      expectStatus(searchBefore, 200, 'T3-19 search before');
      const foundBefore = extractList<Record<string, unknown>>(
        searchBefore.body,
        'items',
      ).some((v) => extractId(v) === venueId);
      expect(foundBefore, 'Open venue must match dateFrom/dateTo search').toBe(
        true,
      );

      const mapBefore = await p1.client.getVenuesMap({ month });
      expectStatus(mapBefore, 200, 'T3-19 map before');
      const pinBefore = (mapBefore.body.pins ?? []).find(
        (p) => extractId(p) === venueId,
      );
      expect(pinBefore).toBeDefined();
      const baselineDays = Number(
        pinBefore!.monthlyAvailableDays ?? pinBefore!.monthly_available_days,
      );

      const availBefore = await p1.client.getVenueAvailability(
        venueId,
        date,
        date,
      );
      expectStatus(availBefore, 200, 'T3-19 availability before');
      const dayBefore = (availBefore.body.days ?? []).find((d) => d.date === date);
      expect(dayBefore?.slots.FULL_DAY.status).toBe('AVAILABLE');

      // Confirm FULL_DAY booking on date D
      await driveBookingToConfirmed({
        plannerClient: p1.client,
        partnerClient: partner2.client,
        venueId,
        slotDate: date,
        timeSlot: 'FULL_DAY',
        performanceTitle: `전일캐시일관성_${uniqueTag('t319')}`,
      });

      // Immediately verify all 3 endpoints reflect the confirmed FULL_DAY lock
      const availAfter = await p1.client.getVenueAvailability(
        venueId,
        date,
        date,
      );
      expectStatus(availAfter, 200, 'T3-19 availability after');
      const dayAfter = (availAfter.body.days ?? []).find((d) => d.date === date);
      expect(dayAfter?.slots.MORNING.status).toBe('OCCUPIED');
      expect(dayAfter?.slots.AFTERNOON.status).toBe('OCCUPIED');
      expect(dayAfter?.slots.EVENING.status).toBe('OCCUPIED');
      expect(dayAfter?.slots.FULL_DAY.status).toBe('OCCUPIED');

      const mapAfter = await p1.client.getVenuesMap({ month });
      expectStatus(mapAfter, 200, 'T3-19 map after');
      const pinAfter = (mapAfter.body.pins ?? []).find(
        (p) => extractId(p) === venueId,
      );
      expect(pinAfter).toBeDefined();
      const afterDays = Number(
        pinAfter!.monthlyAvailableDays ?? pinAfter!.monthly_available_days,
      );
      expect(afterDays).toBe(baselineDays - 1);

      const searchAfter = await p1.client.getVenues({
        dateFrom: date,
        dateTo: date,
        limit: 100,
      });
      expectStatus(searchAfter, 200, 'T3-19 search after');
      const foundAfter = extractList<Record<string, unknown>>(
        searchAfter.body,
        'items',
      ).some((v) => extractId(v) === venueId);
      expect(
        foundAfter,
        'Fully occupied venue on date D must be excluded from dateFrom=D&dateTo=D search',
      ).toBe(false);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-20: Planner Analytics + Binary .xlsx & Korean-Font .pdf Export accuracy & strict tenant isolation', async () => {
    const clients: ApiClient[] = [];
    try {
      const plannerA = await registerFreshUser({
        role: 'PLANNER',
        prefix: 't3_20_plannerA',
        organization: '에이문화기획',
      });
      const plannerB = await registerFreshUser({
        role: 'PLANNER',
        prefix: 't3_20_plannerB',
        organization: '비비밀기획',
      });
      const partner1 = await loginAs('partner1');
      const partner2 = await loginAs('partner2');
      clients.push(
        plannerA.client,
        plannerB.client,
        partner1.client,
        partner2.client,
      );

      const cheongju = await findCheongjuVenue(plannerA.client);
      const cheongjuId = extractId(cheongju);
      const cheongjuDetail = extractVenue(
        (await plannerA.client.getVenue(cheongjuId)).body,
      );
      const cheongjuAnc = (cheongjuDetail.ancillaryFees ??
        cheongjuDetail.ancillary_fees ??
        []) as Array<Record<string, unknown>>;
      const ancillaryItems =
        cheongjuAnc.length > 0
          ? [{ feeId: extractId(cheongjuAnc[0]), quantity: 1 }]
          : undefined;

      const p2Venues = await findVenuesByPartner(partner2.client);
      const p2VenueId = extractId(p2Venues[0]);

      const win = allocateWeekWindow('T3', 20);
      const slotDate = win.weekdays[0];
      const titleA = `서울봄페스티벌_T3_20_${uniqueTag('a')}`;
      const titleB = `비공개타사공연_T3_20_${uniqueTag('b')}`;

      const confA = await driveBookingToConfirmed({
        plannerClient: plannerA.client,
        partnerClient: partner1.client,
        venueId: cheongjuId,
        slotDate,
        timeSlot: 'AFTERNOON',
        method: 'CARD',
        paymentType: 'FULL',
        ancillaryItems,
        performanceTitle: titleA,
      });

      await driveBookingToConfirmed({
        plannerClient: plannerB.client,
        partnerClient: partner2.client,
        venueId: p2VenueId,
        slotDate,
        timeSlot: 'EVENING',
        method: 'CARD',
        paymentType: 'FULL',
        performanceTitle: titleB,
      });

      const expectedPaidA = Number(
        confA.booking.totalFeeKrw ??
          confA.booking.total_fee_krw ??
          confA.payment.amountKrw ??
          0,
      );
      expect(expectedPaidA).toBeGreaterThan(0);

      // 1. Planner A analytics accuracy & tenant isolation
      const analyticsA = await plannerA.client.getPlannerAnalytics();
      expectStatus(analyticsA, 200, 'T3-20 plannerA analytics');
      expect(analyticsA.body.totalPaidKrw).toBe(expectedPaidA);
      expect(JSON.stringify(analyticsA.body.byRegion)).toMatch(
        /CHUNGCHEONG|충청/,
      );
      expect(JSON.stringify(analyticsA.body)).not.toContain(titleB);

      // 2. Binary .xlsx export validation
      const xlsxRes = await plannerA.client.exportPlannerAnalytics('xlsx');
      expectStatus(xlsxRes, 200, 'T3-20 export xlsx');
      expect(xlsxRes.headers['content-type'] ?? '').toContain(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      expect(xlsxRes.buffer).toBeDefined();
      const parsedXlsx = parseAndValidateXlsx(xlsxRes.buffer!);
      assertXlsxContent(parsedXlsx, {
        mustContain: [titleA, CHEONGJU_VENUE_NAME],
        mustNotContain: [titleB],
      });

      // 3. Binary .pdf export validation (embedded Korean font + tenant isolation)
      const pdfRes = await plannerA.client.exportPlannerAnalytics('pdf');
      expectStatus(pdfRes, 200, 'T3-20 export pdf');
      expect(pdfRes.headers['content-type'] ?? '').toContain('application/pdf');
      expect(pdfRes.buffer).toBeDefined();
      assertValidKoreanPdf(pdfRes.buffer!, {
        minBytes: 1024,
        requireEmbeddedFont: true,
        forbiddenTokens: [titleB],
      });
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-21: Partner Analytics real-time updates: Occupancy % (External vs House), Anonymized Peer Views & Revenue Split', async () => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, partner1.client);

      const cheongju = await findCheongjuVenue(p1.client);
      const venueId = extractId(cheongju);
      const detail = extractVenue((await p1.client.getVenue(venueId)).body);
      const ancFees = (detail.ancillaryFees ??
        detail.ancillary_fees ??
        []) as Array<Record<string, unknown>>;
      const ancillaryItems =
        ancFees.length > 0
          ? [{ feeId: extractId(ancFees[0]), quantity: 1 }]
          : undefined;

      // Collect names of other approved venues in CHUNGCHEONG to assert strict anonymization
      const peersRes = await p1.client.getVenues({
        region: 'CHUNGCHEONG',
        limit: 50,
      });
      expectStatus(peersRes, 200, 'T3-21 list peer venues');
      const peerNames = extractList<Record<string, unknown>>(
        peersRes.body,
        'items',
      )
        .filter((v) => extractId(v) !== venueId)
        .map((v) => String(v.nameKo ?? v.name_ko ?? ''))
        .filter((n) => n.length > 0);

      // Isolated 7-day window W (7 days × 3 core slots = 21 total core slots)
      const win = allocateWeekWindow('T3', 21);
      const baselineRes = await partner1.client.getPartnerAnalytics({
        venueId,
        from: win.startDate,
        to: win.endDate,
      });
      expectStatus(baselineRes, 200, 'T3-21 baseline partner analytics');
      const baseViews = sumDailyViews(baselineRes.body.peerViews.venueDaily);
      const baseOccupied = baselineRes.body.occupancy.occupiedSlots;
      const baseRevBase = baselineRes.body.revenue.baseFeeKrw;
      const baseRevAnc = baselineRes.body.revenue.ancillaryFeeKrw;
      const baseRevVat = baselineRes.body.revenue.vatKrw;
      const baseRevTotal = baselineRes.body.revenue.totalKrw;

      // (a) Trigger 3× GET /api/venues/:id detail views
      for (let i = 0; i < 3; i += 1) {
        expectStatus(await p1.client.getVenue(venueId), 200, `T3-21 view #${i + 1}`);
      }

      // (b) Confirm 1 AFTERNOON external booking with 1 ancillary item inside W
      const conf = await driveBookingToConfirmed({
        plannerClient: p1.client,
        partnerClient: partner1.client,
        venueId,
        slotDate: win.weekdays[0],
        timeSlot: 'AFTERNOON',
        method: 'CARD',
        paymentType: 'FULL',
        ancillaryItems,
        performanceTitle: `파트너통계검증_${uniqueTag('t321')}`,
      });
      const bookingObj = extractBooking(conf.booking);
      const expectedBaseDelta = Number(
        bookingObj.baseFeeKrw ?? bookingObj.base_fee_krw ?? 0,
      );
      const expectedAncDelta = Number(
        bookingObj.ancillaryFeeKrw ?? bookingObj.ancillary_fee_krw ?? 0,
      );
      const expectedVatDelta = Number(
        bookingObj.vatKrw ?? bookingObj.vat_krw ?? 0,
      );
      const expectedTotalDelta = Number(
        bookingObj.totalFeeKrw ?? bookingObj.total_fee_krw ?? 0,
      );

      // (c) Block 1 EVENING HOUSE_EVENT inside W
      expectStatus(
        await partner1.client.updateVenueSchedule(venueId, {
          date: win.weekdays[1],
          timeSlot: 'EVENING',
          blockType: 'HOUSE_EVENT',
          title: '자체오케스트라공연_T3_21',
        }),
        200,
        'T3-21 block HOUSE_EVENT',
      );

      // Re-query Partner Analytics for W
      const afterRes = await partner1.client.getPartnerAnalytics({
        venueId,
        from: win.startDate,
        to: win.endDate,
      });
      expectStatus(afterRes, 200, 'T3-21 updated partner analytics');

      const occ = afterRes.body.occupancy;
      expect(occ.totalSlots).toBe(21);
      expect(occ.occupiedSlots).toBe(baseOccupied + 2);
      expect(
        Math.abs(occ.externalRentalPct - (1 / 21) * 100),
      ).toBeLessThanOrEqual(0.2);
      expect(
        Math.abs(occ.houseEventPct - (1 / 21) * 100),
      ).toBeLessThanOrEqual(0.2);
      expect(
        Math.abs(occ.totalPct - (occ.externalRentalPct + occ.houseEventPct)),
      ).toBeLessThanOrEqual(0.2);

      // Views incremented by >= 3 & ZERO competitor venue names leaked in peerViews JSON
      const afterViews = sumDailyViews(afterRes.body.peerViews.venueDaily);
      expect(afterViews).toBeGreaterThanOrEqual(baseViews + 3);
      const peerJson = JSON.stringify(afterRes.body.peerViews);
      for (const peerName of peerNames) {
        expect(
          peerJson,
          `Anonymized peerViews MUST NEVER leak competitor venue name "${peerName}"`,
        ).not.toContain(peerName);
      }

      // Revenue split incremented accurately
      const rev = afterRes.body.revenue;
      expect(rev.baseFeeKrw).toBe(baseRevBase + expectedBaseDelta);
      expect(rev.ancillaryFeeKrw).toBe(baseRevAnc + expectedAncDelta);
      expect(rev.vatKrw).toBe(baseRevVat + expectedVatDelta);
      expect(rev.totalKrw).toBe(baseRevTotal + expectedTotalDelta);
      expect(rev.baseFeeKrw + rev.ancillaryFeeKrw + rev.vatKrw).toBe(rev.totalKrw);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-22: Admin Master Data (regions CRUD + 409 active delete guard), CS Ticket isolation/resolution & Platform KPIs', async () => {
    const clients: ApiClient[] = [];
    let tempRegionId: string | null = null;
    try {
      const p1 = await loginAs('planner1');
      const p2 = await loginAs('planner2');
      const admin = await loginAs('admin');
      clients.push(p1.client, p2.client, admin.client);

      // (a) CS Ticket end-to-end + tenant isolation
      const subject = `전자계약서 다운로드 문의_${uniqueTag('t322')}`;
      const createTicket = await p1.client.createCsTicket({
        subject,
        body: '서명된 계약서 PDF 재다운로드 경로 문의드립니다.',
        category: 'CONTRACT',
      });
      expectStatus(createTicket, [200, 201], 'T3-22 create CS ticket');
      const ticketId = extractId(createTicket.body);

      // Planner 2 MUST NOT see Planner 1's CS ticket
      const p2Tickets = extractList<Record<string, unknown>>(
        (await p2.client.listCsTickets()).body,
        'tickets',
        'items',
      );
      expect(
        p2Tickets.some((t) => extractId(t) === ticketId),
        'Planner 2 must NOT see Planner 1 CS ticket',
      ).toBe(false);

      // Admin sees ticket & resolves it with reply
      const adminTickets = extractList<Record<string, unknown>>(
        (await admin.client.listCsTickets()).body,
        'tickets',
        'items',
      );
      expect(adminTickets.some((t) => extractId(t) === ticketId)).toBe(true);

      const replyText = '정상 처리되었습니다.';
      expectStatus(
        await admin.client.resolveCsTicket(ticketId, {
          status: 'RESOLVED',
          adminReply: replyText,
        }),
        200,
        'T3-22 resolve CS ticket',
      );

      // Planner 1 sees RESOLVED status + admin reply
      const p1Tickets = extractList<Record<string, unknown>>(
        (await p1.client.listCsTickets()).body,
        'tickets',
        'items',
      );
      const updatedTicket = p1Tickets.find((t) => extractId(t) === ticketId);
      expect(updatedTicket).toBeDefined();
      expect(updatedTicket!.status).toBe('RESOLVED');
      expect(JSON.stringify(updatedTicket)).toContain(replyText);

      // (b) Admin regions CRUD + 409 active-venue delete guard
      const tempCode = `TEMP_${uniqueTag('r').toUpperCase().slice(0, 14)}`;
      const createRegRes = await admin.client.createAdminRegion({
        code: tempCode,
        nameKo: '임시테스트권역',
        nameEn: 'Temp Test Region',
        displayOrder: 99,
      });
      expectStatus(createRegRes, [200, 201], 'T3-22 create temp region');
      tempRegionId = extractId(createRegRes.body);

      expectStatus(
        await admin.client.updateAdminRegion(tempRegionId, {
          code: tempCode,
          nameKo: '임시테스트권역_수정',
          nameEn: 'Temp Test Region Updated',
          displayOrder: 99,
        }),
        200,
        'T3-22 update temp region',
      );

      expectStatus(
        await admin.client.deleteAdminRegion(tempRegionId),
        [200, 204],
        'T3-22 delete empty temp region',
      );
      tempRegionId = null;

      // Attempting DELETE on active seeded region (CHUNGCHEONG) MUST fail 409
      const regionsRes = await admin.client.listAdminRegions();
      expectStatus(regionsRes, 200, 'T3-22 list admin regions');
      const allRegions = extractList<Record<string, unknown>>(
        regionsRes.body,
        'regions',
        'items',
      );
      const chungcheongRegion = allRegions.find(
        (r) => String(r.code ?? '') === 'CHUNGCHEONG',
      );
      expect(chungcheongRegion).toBeDefined();
      const chungcheongRegionId = extractId(chungcheongRegion!);
      assertErrorEnvelope(
        await admin.client.deleteAdminRegion(chungcheongRegionId),
        409,
        'T3-22 active region delete guard',
      );

      // (c) Admin platform KPIs across all 5 macro-regions
      const kpiRes = await admin.client.getAdminAnalytics();
      expectStatus(kpiRes, 200, 'T3-22 admin analytics KPIs');
      const kpiJson = JSON.stringify(kpiRes.body);
      for (const code of REGION_CODES) {
        expect(
          kpiJson,
          `Admin analytics must cover macro-region ${code}`,
        ).toContain(code);
      }
    } finally {
      if (tempRegionId && clients[2]) {
        await clients[2].deleteAdminRegion(tempRegionId).catch(() => undefined);
      }
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});
