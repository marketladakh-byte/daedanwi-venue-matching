import { expect, test } from '@playwright/test';
import {
  assertErrorEnvelope,
  createAnonymousClient,
  createApprovedTestVenue,
  createBearerClient,
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  extractQueueNumber,
  extractVenue,
  findCheongjuVenue,
  findVenuesByPartner,
  loginAs,
  registerFreshUser,
  type ApiClient,
} from '../helpers/api';
import { DEMO_ACCOUNTS } from '../helpers/constants';
import {
  buildAppendix1VenuePayload,
  createMinimalPdfBuffer,
  submitCompleteBooking,
} from '../helpers/fixtures';
import { allocateDate, uniqueTag } from '../helpers/slotAllocator';

test.describe('Tier 2 Boundaries — Security, RBAC, Caching & Concurrency (F-23, F-24)', () => {
  test('T2-F23-01: all 10 protected API endpoints reject anonymous requests with strict 401', async () => {
    const anon = await createAnonymousClient();
    try {
      assertErrorEnvelope(await anon.me(), 401, 'T2-F23-01 GET /api/auth/me');
      assertErrorEnvelope(await anon.listBookings(), 401, 'T2-F23-01 GET /api/bookings');
      assertErrorEnvelope(
        await anon.createBooking({ venueId: '1', performanceTitle: 'anon' }),
        401,
        'T2-F23-01 POST /api/bookings',
      );
      assertErrorEnvelope(await anon.listTourPlans(), 401, 'T2-F23-01 GET /api/tour-plans');
      assertErrorEnvelope(await anon.listNotifications(), 401, 'T2-F23-01 GET /api/notifications');
      assertErrorEnvelope(await anon.getPlannerAnalytics(), 401, 'T2-F23-01 GET /api/planner/analytics');
      assertErrorEnvelope(await anon.listPartnerVenues(), 401, 'T2-F23-01 GET /api/partner/venues');
      assertErrorEnvelope(
        await anon.getPartnerAnalytics({ venueId: '1' }),
        401,
        'T2-F23-01 GET /api/partner/analytics',
      );
      assertErrorEnvelope(await anon.listAdminUsers(), 401, 'T2-F23-01 GET /api/admin/users');
      assertErrorEnvelope(await anon.listCsTickets(), 401, 'T2-F23-01 GET /api/cs-tickets');
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F23-02: wrong password, unknown email, and tampered Bearer JWT all return strict 401 cleanly', async () => {
    const anon = await createAnonymousClient();
    const tamperedBearer = await createBearerClient('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZG1pbiJ9.tampered_sig');
    try {
      const badPass = await anon.login(
        DEMO_ACCOUNTS.planner1.email,
        'WrongPassword999!',
      );
      assertErrorEnvelope(badPass, 401, 'T2-F23-02 wrong password');
      expect(badPass.rawText).not.toMatch(/passwordHash|scrypt|JWT_SECRET/i);

      const unknownEmail = await anon.login(
        'no-such-user-999@demo.kr',
        'Demo1234!',
      );
      assertErrorEnvelope(unknownEmail, 401, 'T2-F23-02 unknown email');

      const badJwt = await tamperedBearer.me();
      assertErrorEnvelope(badJwt, 401, 'T2-F23-02 tampered Bearer JWT');
      expect(badJwt.rawText).not.toMatch(/JWT_SECRET|JsonWebTokenError.*\bat\s/i);
    } finally {
      await anon.dispose();
      await tamperedBearer.dispose();
    }
  });

  test('T2-F23-03: self-registration blocks ADMIN privilege escalation and rejects duplicate email with 409', async () => {
    const anon = await createAnonymousClient();
    try {
      const adminReg = await anon.register({
        email: `escalate_${uniqueTag('t2f2303')}@test.kr`,
        password: 'StrongPassword123!',
        name: '권한상승시도',
        role: 'ADMIN',
      });
      assertErrorEnvelope(
        adminReg,
        [400, 403, 422],
        'T2-F23-03 ADMIN self-registration blocked',
      );

      const dupEmail = await anon.register({
        email: DEMO_ACCOUNTS.planner1.email,
        password: 'StrongPassword123!',
        name: '중복이메일',
        role: 'PLANNER',
      });
      assertErrorEnvelope(dupEmail, 409, 'T2-F23-03 duplicate email registration');
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F23-04: cross-role RBAC matrix sweep enforces strict 403 across planner and partner portals', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const cheongjuId = extractId(cheongju);

      // PLANNER hitting PARTNER & ADMIN endpoints -> 403
      assertErrorEnvelope(
        await planner1.listPartnerVenues(),
        403,
        'T2-F23-04 planner -> /api/partner/venues',
      );
      assertErrorEnvelope(
        await planner1.getPartnerAnalytics({ venueId: cheongjuId }),
        403,
        'T2-F23-04 planner -> /api/partner/analytics',
      );
      assertErrorEnvelope(
        await planner1.getAdminAnalytics(),
        403,
        'T2-F23-04 planner -> /api/admin/analytics',
      );

      // PARTNER hitting PLANNER & ADMIN endpoints -> 403
      assertErrorEnvelope(
        await partner1.createBooking({
          venueId: cheongjuId,
          performanceTitle: '파트너 신청 시도',
        }),
        403,
        'T2-F23-04 partner -> POST /api/bookings',
      );
      assertErrorEnvelope(
        await partner1.getPlannerAnalytics(),
        403,
        'T2-F23-04 partner -> /api/planner/analytics',
      );
      assertErrorEnvelope(
        await partner1.listAdminUsers(),
        403,
        'T2-F23-04 partner -> /api/admin/users',
      );
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F23-05: EC-18 bookings IDOR rejects cross-tenant planner2 and partner2 reads and transitions with 403', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');
    const { client: partner2 } = await loginAs('partner2');
    const slotDate = allocateDate('T2', 62, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'MORNING',
      });
      expectStatus(createRes, 201, 'T2-F23-05 create planner1 booking');
      const bookingId = extractId(createRes.body);

      assertErrorEnvelope(
        await planner2.getBooking(bookingId),
        403,
        'T2-F23-05 planner2 IDOR GET booking',
      );
      assertErrorEnvelope(
        await planner2.transitionBooking(bookingId, { action: 'CANCEL' }),
        403,
        'T2-F23-05 planner2 IDOR CANCEL booking',
      );
      assertErrorEnvelope(
        await partner2.getBooking(bookingId),
        403,
        'T2-F23-05 partner2 IDOR GET booking',
      );
      assertErrorEnvelope(
        await partner2.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        403,
        'T2-F23-05 partner2 IDOR START_REVIEW booking',
      );
    } finally {
      await planner1.dispose();
      await planner2.dispose();
      await partner2.dispose();
    }
  });

  test('T2-F23-06: EC-18 confidential documents and signed contract PDF enforce 401 anonymous and 403 IDOR', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');
    const { client: partner1 } = await loginAs('partner1');
    const { client: partner2 } = await loginAs('partner2');
    const anon = await createAnonymousClient();
    const slotDate = allocateDate('T2', 63, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(createRes, 201, 'T2-F23-06 create booking');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F23-06 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
        'T2-F23-06 APPROVE',
      );
      expectStatus(
        await planner1.signContract(bookingId),
        [200, 201],
        'T2-F23-06 signContract',
      );

      const detailRes = await planner1.getBooking(bookingId);
      expectStatus(detailRes, 200, 'T2-F23-06 get booking docs');
      const docs = extractList(extractBooking(detailRes.body), 'documents');
      expect(docs.length).toBeGreaterThan(0);
      const docId = extractId(docs[0]);

      // Anonymous -> 401
      assertErrorEnvelope(
        await anon.downloadBookingDocument(bookingId, docId),
        401,
        'T2-F23-06 anon doc download',
      );
      assertErrorEnvelope(
        await anon.downloadContractPdf(bookingId),
        401,
        'T2-F23-06 anon contract PDF',
      );

      // Cross-tenant planner2 & partner2 -> 403
      assertErrorEnvelope(
        await planner2.downloadBookingDocument(bookingId, docId),
        403,
        'T2-F23-06 planner2 IDOR doc download',
      );
      assertErrorEnvelope(
        await partner2.downloadBookingDocument(bookingId, docId),
        403,
        'T2-F23-06 partner2 IDOR doc download',
      );
      assertErrorEnvelope(
        await planner2.downloadContractPdf(bookingId),
        403,
        'T2-F23-06 planner2 IDOR contract PDF',
      );
      assertErrorEnvelope(
        await partner2.downloadContractPdf(bookingId),
        403,
        'T2-F23-06 partner2 IDOR contract PDF',
      );
    } finally {
      await planner1.dispose();
      await planner2.dispose();
      await partner1.dispose();
      await partner2.dispose();
      await anon.dispose();
    }
  });

  test('T2-F23-07: EC-18 partner2 receives strict 403 across all 4 partner1 venue mutation and analytics endpoints', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const { client: partner2 } = await loginAs('partner2');
    const slotDate = allocateDate('T2', 64, 'WEEKDAY');

    try {
      const p1Venues = await findVenuesByPartner(partner1);
      expect(p1Venues.length).toBeGreaterThan(0);
      const p1VenueId = extractId(p1Venues[0]);

      assertErrorEnvelope(
        await partner2.updatePartnerVenue(
          p1VenueId,
          buildAppendix1VenuePayload({ nameKo: 'IDOR수정시도' }),
        ),
        403,
        'T2-F23-07 partner2 PUT venue',
      );

      assertErrorEnvelope(
        await partner2.uploadVenueEquipmentPdf(p1VenueId, {
          name: 'idor.pdf',
          mimeType: 'application/pdf',
          buffer: createMinimalPdfBuffer('IDOR PDF'),
        }),
        403,
        'T2-F23-07 partner2 POST equipment-pdf',
      );

      assertErrorEnvelope(
        await partner2.updateVenueSchedule(p1VenueId, {
          date: slotDate,
          timeSlot: 'MORNING',
          blockType: 'HOUSE_EVENT',
          title: 'IDOR 일정 차단',
        }),
        403,
        'T2-F23-07 partner2 PUT schedules',
      );

      assertErrorEnvelope(
        await partner2.getPartnerAnalytics({ venueId: p1VenueId }),
        403,
        'T2-F23-07 partner2 GET analytics',
      );
    } finally {
      await partner1.dispose();
      await partner2.dispose();
    }
  });

  test('T2-F23-08: confidential upload paths are not served statically (404) and errors never leak secrets or stack traces', async () => {
    const anon = await createAnonymousClient();
    try {
      const probes = [
        '/uploads/',
        '/uploads/proposal.pdf',
        '/data/uploads/proposal.pdf',
        '/api/nonexistent-endpoint-security-probe',
      ];

      for (const path of probes) {
        const res = await anon.rawRequest('GET', path);
        // Upload static paths must never return 200 file listings or binary downloads
        if (path.startsWith('/uploads') || path.startsWith('/data/uploads')) {
          expect(res.status).toBe(404);
        } else {
          expect([404, 405]).toContain(res.status);
        }
        expect(res.rawText).not.toMatch(/passwordHash|JWT_SECRET|ENCRYPTION_KEY/);
        expect(res.rawText).not.toMatch(/\bat\s+\S+\s+\(\/.*:\d+:\d+\)/);
      }
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F24-01: EC-01 15 concurrent planners burst yields exact queue numbers 1..15 with zero SQLITE_BUSY errors', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 65, 'WEEKDAY');
    const ephemeralClients: ApiClient[] = [];

    try {
      const cheongju = await findCheongjuVenue(partner1);
      const venueId = extractId(cheongju);

      const users = await Promise.all(
        Array.from({ length: 15 }, (_, idx) =>
          registerFreshUser({
            role: 'PLANNER',
            prefix: `t2f2401_p${idx}`,
          }),
        ),
      );
      for (const u of users) {
        ephemeralClients.push(u.client);
      }

      const results = await Promise.all(
        users.map((u, idx) =>
          submitCompleteBooking(u.client, {
            venueId,
            slotDate,
            timeSlot: 'AFTERNOON',
            performanceTitle: `오픈버스트15_${idx}`,
          }),
        ),
      );

      const queueNumbers: number[] = [];
      for (const res of results) {
        expectStatus(res, 201, 'T2-F24-01 15-burst booking');
        queueNumbers.push(extractQueueNumber(res.body));
      }

      const expected = Array.from({ length: 15 }, (_, i) => i + 1);
      expect([...queueNumbers].sort((a, b) => a - b)).toEqual(expected);

      const availRes = await partner1.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availRes, 200, 'T2-F24-01 check availability');
      const slot = availRes.body.days.find((d) => d.date === slotDate)?.slots
        .AFTERNOON;
      expect(slot?.status).toBe('PENDING');
      expect(slot?.queueCount).toBe(15);
    } finally {
      await Promise.all(ephemeralClients.map((c) => c.dispose()));
      await partner1.dispose();
    }
  });

  test('T2-F24-02: EC-05 concurrent double-confirmation race locks slot to exactly 1 CONFIRMED winner and 409 loser', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 66, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const b1Res = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
      });
      expectStatus(b1Res, 201, 'T2-F24-02 #1 submit');
      const b1Id = extractId(b1Res.body);

      const b2Res = await submitCompleteBooking(planner2, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
      });
      expectStatus(b2Res, 201, 'T2-F24-02 #2 submit');
      const b2Id = extractId(b2Res.body);

      expectStatus(
        await partner1.transitionBooking(b1Id, { action: 'START_REVIEW' }),
        200,
        'T2-F24-02 #1 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(b2Id, { action: 'START_REVIEW' }),
        200,
        'T2-F24-02 #2 START_REVIEW',
      );

      // Attempt simultaneous approval first
      const [app1, app2] = await Promise.all([
        partner1.transitionBooking(b1Id, { action: 'APPROVE' }),
        partner1.transitionBooking(b2Id, { action: 'APPROVE' }),
      ]);

      if (app1.status === 200 && app2.status === 200) {
        // Both approved -> sign both, then race payments concurrently
        expectStatus(await planner1.signContract(b1Id), [200, 201], 'T2-F24-02 #1 sign');
        expectStatus(await planner2.signContract(b2Id), [200, 201], 'T2-F24-02 #2 sign');

        const [pay1, pay2] = await Promise.all([
          planner1.payBooking(b1Id, {
            method: 'CARD',
            paymentType: 'DEPOSIT',
            idempotencyKey: uniqueTag('t2f2402_p1'),
          }),
          planner2.payBooking(b2Id, {
            method: 'CARD',
            paymentType: 'DEPOSIT',
            idempotencyKey: uniqueTag('t2f2402_p2'),
          }),
        ]);

        const okPays = [pay1, pay2].filter((r) => r.status === 200 || r.status === 201);
        const conflictPays = [pay1, pay2].filter((r) => r.status === 409);
        expect(okPays).toHaveLength(1);
        expect(conflictPays).toHaveLength(1);
        assertErrorEnvelope(conflictPays[0], 409, 'T2-F24-02 payment race loser');
      } else {
        // Single-approval lock serialized the concurrent approval calls
        const okApps = [app1, app2].filter((r) => r.status === 200);
        const conflictApps = [app1, app2].filter((r) => r.status === 409);
        expect(okApps).toHaveLength(1);
        expect(conflictApps).toHaveLength(1);
        assertErrorEnvelope(conflictApps[0], 409, 'T2-F24-02 approval race loser');

        const winnerClient = app1.status === 200 ? planner1 : planner2;
        const winnerId = app1.status === 200 ? b1Id : b2Id;
        expectStatus(await winnerClient.signContract(winnerId), [200, 201], 'T2-F24-02 winner sign');
        expectStatus(
          await winnerClient.payBooking(winnerId, {
            method: 'CARD',
            paymentType: 'DEPOSIT',
          }),
          [200, 201],
          'T2-F24-02 winner pay',
        );
      }

      const [f1, f2, avail] = await Promise.all([
        planner1.getBooking(b1Id),
        planner2.getBooking(b2Id),
        planner1.getVenueAvailability(venueId, slotDate, slotDate),
      ]);
      const finalStatuses = [
        String(extractBooking(f1.body).status),
        String(extractBooking(f2.body).status),
      ];
      expect(finalStatuses.filter((s) => s === 'CONFIRMED')).toHaveLength(1);
      expect(
        avail.body.days.find((d) => d.date === slotDate)?.slots.EVENING.status,
      ).toBe('OCCUPIED');
    } finally {
      await planner1.dispose();
      await planner2.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F24-03: availability cache invalidates immediately when sole booking is CANCELLED', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const slotDate = allocateDate('T2', 67, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const createRes = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'MORNING',
      });
      expectStatus(createRes, 201, 'T2-F24-03 create sole booking');
      const bookingId = extractId(createRes.body);

      // Prime availability cache with PENDING
      const cachedPending = await planner1.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(cachedPending, 200, 'T2-F24-03 prime PENDING cache');
      const preSlot = cachedPending.body.days.find((d) => d.date === slotDate)
        ?.slots.MORNING;
      expect(preSlot?.status).toBe('PENDING');
      expect(preSlot?.queueCount).toBe(1);

      // Cancel booking
      expectStatus(
        await planner1.transitionBooking(bookingId, { action: 'CANCEL' }),
        200,
        'T2-F24-03 CANCEL sole booking',
      );

      // Immediate re-read MUST reflect AVAILABLE (cache invalidated)
      const afterCancel = await planner1.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(afterCancel, 200, 'T2-F24-03 post-cancel availability');
      const postSlot = afterCancel.body.days.find((d) => d.date === slotDate)
        ?.slots.MORNING;
      expect(postSlot?.status).toBe('AVAILABLE');
      expect(postSlot?.queueCount).toBe(0);
    } finally {
      await planner1.dispose();
    }
  });

  test('T2-F24-04: Admin suspending venue immediately invalidates both /api/venues and /api/venues/map caches', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const { client: admin } = await loginAs('admin');
    const anon = await createAnonymousClient();
    let venueId: string | null = null;

    try {
      const uniqueName = `캐시무효화홀_${uniqueTag('t2f2404')}`;
      const created = await createApprovedTestVenue(partner1, admin, {
        nameKo: uniqueName,
        regionCode: 'CHUNGCHEONG',
      });
      venueId = created.venueId;

      // Prime both search and map caches
      const preSearch = await anon.getVenues({ q: uniqueName });
      expectStatus(preSearch, 200, 'T2-F24-04 prime search cache');
      expect(
        extractList(preSearch.body, 'items').map((v) => extractId(v)),
      ).toContain(venueId);

      const preMap = await anon.getVenuesMap({ region: 'CHUNGCHEONG' });
      expectStatus(preMap, 200, 'T2-F24-04 prime map cache');
      expect(
        extractList(preMap.body, 'pins').map((p) => extractId(p)),
      ).toContain(venueId);

      // Suspend venue via Admin
      expectStatus(
        await admin.approveVenue(venueId, {
          status: 'SUSPENDED',
          reason: '캐시 무효화 검증 중단',
        }),
        200,
        'T2-F24-04 suspend venue',
      );

      // Immediate re-read of both endpoints must exclude suspended venue
      const postSearch = await anon.getVenues({ q: uniqueName });
      expectStatus(postSearch, 200, 'T2-F24-04 post-suspend search');
      expect(
        extractList(postSearch.body, 'items').map((v) => extractId(v)),
      ).not.toContain(venueId);

      const postMap = await anon.getVenuesMap({ region: 'CHUNGCHEONG' });
      expectStatus(postMap, 200, 'T2-F24-04 post-suspend map');
      expect(
        extractList(postMap.body, 'pins').map((p) => extractId(p)),
      ).not.toContain(venueId);
    } finally {
      if (venueId) {
        await admin.approveVenue(venueId, {
          status: 'SUSPENDED',
          reason: 'T2-F24-04 cleanup',
        });
      }
      await partner1.dispose();
      await admin.dispose();
      await anon.dispose();
    }
  });

  test('T2-F24-05: 28 concurrent mixed map/availability reads and schedule writes succeed with zero lock errors', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const anon = await createAnonymousClient();
    const d1 = allocateDate('T2', 68, 'WEEKDAY');
    const d2 = allocateDate('T2', 69, 'WEEKDAY');
    const d3 = allocateDate('T2', 70, 'WEEKDAY');
    const writeDates = [d1, d2, d3] as const;
    let venueId = '';

    try {
      const cheongju = await findCheongjuVenue(anon);
      venueId = extractId(cheongju);

      const mapReads = Array.from({ length: 15 }, () =>
        anon.getVenuesMap({ region: 'CHUNGCHEONG' }),
      );
      const availReads = Array.from({ length: 10 }, () =>
        anon.getVenueAvailability(venueId, d1, d3),
      );
      const scheduleWrites = writeDates.map((dt, idx) =>
        partner1.updateVenueSchedule(venueId, {
          date: dt,
          timeSlot: 'MORNING',
          blockType: 'HOUSE_EVENT',
          title: `동시워크로드행사_${idx}`,
        }),
      );

      const [mapResults, availResults, writeResults] = await Promise.all([
        Promise.all(mapReads),
        Promise.all(availReads),
        Promise.all(scheduleWrites),
      ]);

      for (const r of [...mapResults, ...availResults, ...writeResults]) {
        expectStatus(r, 200, 'T2-F24-05 mixed concurrent request');
      }

      // Final availability read must match all 3 written schedule blocks
      const finalAvail = await anon.getVenueAvailability(venueId, d1, d3);
      expectStatus(finalAvail, 200, 'T2-F24-05 final availability');
      for (const dt of writeDates) {
        const slot = finalAvail.body.days.find((d) => d.date === dt)?.slots
          .MORNING;
        expect(slot?.status).toBe('OCCUPIED');
      }
    } finally {
      if (venueId) {
        for (const dt of writeDates) {
          await partner1.updateVenueSchedule(venueId, {
            date: dt,
            timeSlot: 'MORNING',
            blockType: 'OPEN',
          });
        }
      }
      await partner1.dispose();
      await anon.dispose();
    }
  });

  test('T2-F24-06: partner baseRates edit immediately invalidates /api/venues/:id and /api/venues/map caches', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const { client: admin } = await loginAs('admin');
    const anon = await createAnonymousClient();
    let venueId: string | null = null;

    try {
      const initialRates = [
        { dayType: 'WEEKDAY', timeSlot: 'MORNING', priceKrw: 300_000 },
        { dayType: 'WEEKDAY', timeSlot: 'AFTERNOON', priceKrw: 500_000 },
        { dayType: 'WEEKDAY', timeSlot: 'EVENING', priceKrw: 700_000 },
        { dayType: 'WEEKDAY', timeSlot: 'FULL_DAY', priceKrw: 1_350_000 },
        { dayType: 'WEEKDAY', timeSlot: 'LATE_NIGHT_SETUP', priceKrw: 300_000 },
        { dayType: 'WEEKEND', timeSlot: 'MORNING', priceKrw: 450_000 },
        { dayType: 'WEEKEND', timeSlot: 'AFTERNOON', priceKrw: 750_000 },
        { dayType: 'WEEKEND', timeSlot: 'EVENING', priceKrw: 1_000_000 },
        { dayType: 'WEEKEND', timeSlot: 'FULL_DAY', priceKrw: 2_000_000 },
        { dayType: 'WEEKEND', timeSlot: 'LATE_NIGHT_SETUP', priceKrw: 400_000 },
      ];

      const created = await createApprovedTestVenue(partner1, admin, {
        nameKo: `단가캐시갱신홀_${uniqueTag('t2f2406')}`,
        regionCode: 'CHUNGCHEONG',
        baseRates: initialRates,
      });
      venueId = created.venueId;

      // Prime detail and map caches
      const preDetail = await anon.getVenue(venueId);
      expectStatus(preDetail, 200, 'T2-F24-06 prime detail cache');
      const preMap = await anon.getVenuesMap({ region: 'CHUNGCHEONG' });
      expectStatus(preMap, 200, 'T2-F24-06 prime map cache');
      const prePin = extractList(preMap.body, 'pins').find(
        (p) => extractId(p) === venueId,
      );
      expect(prePin).toBeDefined();
      expect(Number(prePin!.minBaseFeeKrw ?? prePin!.min_base_fee_krw)).toBe(
        300_000,
      );

      // Update baseRates so minimum fee changes cleanly to 900_000
      const updatedRates = initialRates.map((r) => ({
        ...r,
        priceKrw: r.priceKrw < 900_000 ? 900_000 : r.priceKrw + 500_000,
      }));
      const updatePayload = buildAppendix1VenuePayload({
        nameKo: String(
          extractVenue(preDetail.body).nameKo ??
            extractVenue(preDetail.body).name_ko,
        ),
        regionCode: 'CHUNGCHEONG',
        baseRates: updatedRates,
      });

      const updRes = await partner1.updatePartnerVenue(venueId, updatePayload);
      expectStatus(updRes, 200, 'T2-F24-06 update baseRates');

      // Immediate re-reads must reflect new 900_000 minimum fee
      const postDetail = await anon.getVenue(venueId);
      expectStatus(postDetail, 200, 'T2-F24-06 post-update detail');
      const postRates = extractList(
        extractVenue(postDetail.body),
        'baseRates',
        'base_rates',
      );
      const minDetailRate = Math.min(
        ...postRates.map((r) => Number(r.priceKrw ?? r.price_krw)),
      );
      expect(minDetailRate).toBe(900_000);

      const postMap = await anon.getVenuesMap({ region: 'CHUNGCHEONG' });
      expectStatus(postMap, 200, 'T2-F24-06 post-update map');
      const postPin = extractList(postMap.body, 'pins').find(
        (p) => extractId(p) === venueId,
      );
      expect(postPin).toBeDefined();
      expect(Number(postPin!.minBaseFeeKrw ?? postPin!.min_base_fee_krw)).toBe(
        900_000,
      );
    } finally {
      if (venueId) {
        await admin.approveVenue(venueId, {
          status: 'SUSPENDED',
          reason: 'T2-F24-06 cleanup',
        });
      }
      await partner1.dispose();
      await admin.dispose();
      await anon.dispose();
    }
  });
});
