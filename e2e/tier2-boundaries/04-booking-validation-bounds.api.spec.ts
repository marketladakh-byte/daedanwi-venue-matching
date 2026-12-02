import { expect, test } from '@playwright/test';
import {
  assertErrorEnvelope,
  createAnonymousClient,
  createApprovedTestVenue,
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  extractVenue,
  findCheongjuVenue,
  findVenueByLateNightFlag,
  loginAs,
} from '../helpers/api';
import {
  buildFourPhaseBookingPayload,
  createFourMandatoryDocs,
  createInvalidFile,
  createSupplementDoc,
  submitCompleteBooking,
} from '../helpers/fixtures';
import { allocateDate, uniqueTag } from '../helpers/slotAllocator';

test.describe('Tier 2 Boundaries — Booking Validation & Mandatory Documents (F-09, F-10)', () => {
  test('T2-F09-01: EC-09 LATE_NIGHT_SETUP is rejected with 422 on a venue with allowLateNightWork=false', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const { client: admin } = await loginAs('admin');
    const slotDate = allocateDate('T2', 8, 'WEEKDAY');
    let ephemeralVenueId: string | null = null;

    try {
      let targetVenue = await findVenueByLateNightFlag(planner1, false);
      if (!targetVenue) {
        const created = await createApprovedTestVenue(partner1, admin, {
          nameKo: `심야불가공연장_${uniqueTag('t2f0901')}`,
          restrictions: {
            allowLateNightWork: false,
            noiseRestriction: '22시 이후 작업 금지',
            allowFirePyro: false,
            allowConfetti: false,
            allowFoodBeverage: false,
            rentalPolicyText: '심야 셋업 불가',
            paymentDeadlineBusinessDays: 3,
          },
        });
        ephemeralVenueId = created.venueId;
        targetVenue = created.venue;
      }
      const venueId = extractId(targetVenue);

      const res = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'LATE_NIGHT_SETUP',
      });
      const err = assertErrorEnvelope(
        res,
        422,
        'T2-F09-01 late-night blocked venue',
      );
      expect(JSON.stringify(err)).toMatch(/LATE_NIGHT|심야|late.?night/i);

      const availRes = await planner1.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availRes, 200, 'T2-F09-01 check availability unchanged');
      const day = availRes.body.days.find((d) => d.date === slotDate);
      expect(day?.slots.LATE_NIGHT_SETUP.status).toBe('AVAILABLE');
    } finally {
      if (ephemeralVenueId) {
        await admin.approveVenue(ephemeralVenueId, {
          status: 'SUSPENDED',
          reason: 'T2-F09-01 cleanup',
        });
      }
      await planner1.dispose();
      await partner1.dispose();
      await admin.dispose();
    }
  });

  test('T2-F09-02: EC-10 expectedAudienceCount > venue.totalSeats triggers capacity guard or explicit warning', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const slotDate = allocateDate('T2', 9, 'WEEKDAY');
    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);
      const detailRes = await planner1.getVenue(venueId);
      expectStatus(detailRes, 200, 'T2-F09-02 venue detail');
      const venue = extractVenue(detailRes.body);
      const totalSeats = Number(venue.totalSeats ?? venue.total_seats ?? 1493);

      const res = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
        expectedAudienceCount: totalSeats + 500,
      });

      if ([400, 422].includes(res.status)) {
        const err = assertErrorEnvelope(
          res,
          [400, 422],
          'T2-F09-02 capacity exceeded rejection',
        );
        expect(JSON.stringify(err)).toMatch(/seat|capacity|audience|좌석|수용|관객/i);
      } else {
        expectStatus(res, 201, 'T2-F09-02 capacity exceeded warning mode');
        const bodyText = JSON.stringify(res.body);
        const warnings =
          (res.body.warnings as unknown[]) ??
          (extractBooking(res.body).warnings as unknown[]);
        const capacityWarning =
          res.body.capacityWarning ??
          extractBooking(res.body).capacityWarning ??
          extractBooking(res.body).capacity_warning;
        const hasWarning =
          (Array.isArray(warnings) && warnings.length > 0) ||
          Boolean(capacityWarning) ||
          /warning|좌석|수용|초과|capacity/i.test(bodyText);
        expect(hasWarning).toBe(true);
      }
    } finally {
      await planner1.dispose();
    }
  });

  test('T2-F09-03: EC-03 applying on a slot already OCCUPIED by partner HOUSE_EVENT returns strict 409', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const { client: planner1 } = await loginAs('planner1');
    const slotDate = allocateDate('T2', 10, 'WEEKDAY');
    let venueId = '';

    try {
      const cheongju = await findCheongjuVenue(planner1);
      venueId = extractId(cheongju);

      const blockRes = await partner1.updateVenueSchedule(venueId, {
        date: slotDate,
        timeSlot: 'MORNING',
        blockType: 'HOUSE_EVENT',
        title: '오전 자체 기획공연',
      });
      expectStatus(blockRes, 200, 'T2-F09-03 block MORNING');

      const bookRes = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'MORNING',
      });
      assertErrorEnvelope(bookRes, 409, 'T2-F09-03 apply on OCCUPIED MORNING');
    } finally {
      if (venueId) {
        await partner1.updateVenueSchedule(venueId, {
          date: slotDate,
          timeSlot: 'MORNING',
          blockType: 'OPEN',
        });
      }
      await partner1.dispose();
      await planner1.dispose();
    }
  });

  test('T2-F09-04: EC-08 applying for FULL_DAY when AFTERNOON is OCCUPIED returns strict 409', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const { client: planner1 } = await loginAs('planner1');
    const slotDate = allocateDate('T2', 11, 'WEEKDAY');
    let venueId = '';

    try {
      const cheongju = await findCheongjuVenue(planner1);
      venueId = extractId(cheongju);

      const blockRes = await partner1.updateVenueSchedule(venueId, {
        date: slotDate,
        timeSlot: 'AFTERNOON',
        blockType: 'HOUSE_EVENT',
        title: '오후 자체 행사',
      });
      expectStatus(blockRes, 200, 'T2-F09-04 block AFTERNOON');

      const bookRes = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'FULL_DAY',
      });
      assertErrorEnvelope(bookRes, 409, 'T2-F09-04 FULL_DAY overlaps OCCUPIED AFTERNOON');
    } finally {
      if (venueId) {
        await partner1.updateVenueSchedule(venueId, {
          date: slotDate,
          timeSlot: 'AFTERNOON',
          blockType: 'OPEN',
        });
      }
      await partner1.dispose();
      await planner1.dispose();
    }
  });

  test('T2-F09-05: POST /api/bookings rejects zero/negative audience, empty title, and invalid timeSlot', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const slotDate = allocateDate('T2', 12, 'WEEKDAY');
    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const zeroAud = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'MORNING',
        expectedAudienceCount: 0,
      });
      assertErrorEnvelope(zeroAud, [400, 422], 'T2-F09-05 audience=0');

      const negAud = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'MORNING',
        expectedAudienceCount: -50,
      });
      assertErrorEnvelope(negAud, [400, 422], 'T2-F09-05 audience=-50');

      const emptyTitle = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'MORNING',
        performanceTitle: '',
      });
      assertErrorEnvelope(emptyTitle, [400, 422], 'T2-F09-05 empty performanceTitle');

      const basePayload = buildFourPhaseBookingPayload({
        venueId,
        slotDate,
        timeSlot: 'MORNING',
      });
      const badSlotPayload: Record<string, unknown> = {
        ...basePayload,
        slots: [{ slotDate, timeSlot: 'MIDNIGHT' }],
      };
      const badSlot = await planner1.createBooking(
        badSlotPayload,
        createFourMandatoryDocs('badslot'),
      );
      assertErrorEnvelope(badSlot, [400, 422], 'T2-F09-05 invalid timeSlot=MIDNIGHT');
    } finally {
      await planner1.dispose();
    }
  });

  test('T2-F09-06: POST /api/bookings rejects inverted scheduleSegments and past slotDate', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const slotDate = allocateDate('T2', 13, 'WEEKDAY');
    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const invertedSegRes = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
        scheduleSegments: [
          {
            phase: 'SETUP',
            startDatetime: `${slotDate}T16:00:00+09:00`,
            endDatetime: `${slotDate}T13:00:00+09:00`,
            notes: '역전된 시간 구간',
          },
          {
            phase: 'REHEARSAL',
            startDatetime: `${slotDate}T14:00:00+09:00`,
            endDatetime: `${slotDate}T14:30:00+09:00`,
          },
          {
            phase: 'PERFORMANCE',
            startDatetime: `${slotDate}T15:00:00+09:00`,
            endDatetime: `${slotDate}T16:00:00+09:00`,
          },
          {
            phase: 'STRIKE',
            startDatetime: `${slotDate}T16:00:00+09:00`,
            endDatetime: `${slotDate}T17:00:00+09:00`,
          },
        ],
      });
      assertErrorEnvelope(invertedSegRes, [400, 422], 'T2-F09-06 inverted scheduleSegments');

      const pastDateRes = await submitCompleteBooking(planner1, {
        venueId,
        slotDate: '2020-01-01',
        timeSlot: 'AFTERNOON',
      });
      assertErrorEnvelope(pastDateRes, [400, 422], 'T2-F09-06 past slotDate');
    } finally {
      await planner1.dispose();
    }
  });

  test('T2-F10-01: EC-11 omitting PERFORMANCE_PROPOSAL returns strict 422 identifying PERFORMANCE_PROPOSAL', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const slotDate = allocateDate('T2', 14, 'WEEKDAY');
    try {
      const cheongju = await findCheongjuVenue(planner1);
      const res = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'MORNING',
        omitDocTypes: ['PERFORMANCE_PROPOSAL'],
      });
      const err = assertErrorEnvelope(res, 422, 'T2-F10-01 missing PERFORMANCE_PROPOSAL');
      expect(JSON.stringify(err)).toContain('PERFORMANCE_PROPOSAL');
    } finally {
      await planner1.dispose();
    }
  });

  test('T2-F10-02: EC-11 omitting CAST_STAFF_ROSTER returns strict 422 identifying CAST_STAFF_ROSTER', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const slotDate = allocateDate('T2', 15, 'WEEKDAY');
    try {
      const cheongju = await findCheongjuVenue(planner1);
      const res = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'MORNING',
        omitDocTypes: ['CAST_STAFF_ROSTER'],
      });
      const err = assertErrorEnvelope(res, 422, 'T2-F10-02 missing CAST_STAFF_ROSTER');
      expect(JSON.stringify(err)).toContain('CAST_STAFF_ROSTER');
    } finally {
      await planner1.dispose();
    }
  });

  test('T2-F10-03: EC-11 omitting SAFETY_PLAN returns strict 422 identifying SAFETY_PLAN', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const slotDate = allocateDate('T2', 16, 'WEEKDAY');
    try {
      const cheongju = await findCheongjuVenue(planner1);
      const res = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'MORNING',
        omitDocTypes: ['SAFETY_PLAN'],
      });
      const err = assertErrorEnvelope(res, 422, 'T2-F10-03 missing SAFETY_PLAN');
      expect(JSON.stringify(err)).toContain('SAFETY_PLAN');
    } finally {
      await planner1.dispose();
    }
  });

  test('T2-F10-04: EC-11 omitting BUSINESS_REG_CERT returns strict 422 identifying BUSINESS_REG_CERT', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const slotDate = allocateDate('T2', 17, 'WEEKDAY');
    try {
      const cheongju = await findCheongjuVenue(planner1);
      const res = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'MORNING',
        omitDocTypes: ['BUSINESS_REG_CERT'],
      });
      const err = assertErrorEnvelope(res, 422, 'T2-F10-04 missing BUSINESS_REG_CERT');
      expect(JSON.stringify(err)).toContain('BUSINESS_REG_CERT');
    } finally {
      await planner1.dispose();
    }
  });

  test('T2-F10-05: EC-12 multi-round supplement versioning (v1->v2->v3) and rejecting supplement upload while APPROVED (409)', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 18, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(createRes, 201, 'T2-F10-05 create booking');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F10-05 START_REVIEW',
      );

      // Round 1 supplement
      expectStatus(
        await partner1.transitionBooking(bookingId, {
          action: 'REQUEST_SUPPLEMENT',
          reason: '1차 보완: 비상 대피 동선도 누락',
        }),
        200,
        'T2-F10-05 REQUEST_SUPPLEMENT #1',
      );
      const up2 = await planner1.uploadBookingDocument(
        bookingId,
        'SAFETY_PLAN',
        createSupplementDoc(2, 'pdf'),
        { supplementNote: '1차 보완 대피 동선도 첨부' },
      );
      expectStatus(up2, [200, 201], 'T2-F10-05 upload v2');

      const afterR1 = await planner1.getBooking(bookingId);
      expectStatus(afterR1, 200, 'T2-F10-05 get after R1');
      expect(extractBooking(afterR1.body).status).toBe('UNDER_REVIEW');

      // Round 2 supplement
      expectStatus(
        await partner1.transitionBooking(bookingId, {
          action: 'REQUEST_SUPPLEMENT',
          reason: '2차 보완: 소방 책임자 서명 누락',
        }),
        200,
        'T2-F10-05 REQUEST_SUPPLEMENT #2',
      );
      const up3 = await planner1.uploadBookingDocument(
        bookingId,
        'SAFETY_PLAN',
        createSupplementDoc(3, 'pdf'),
        { supplementNote: '2차 보완 서명본 제출' },
      );
      expectStatus(up3, [200, 201], 'T2-F10-05 upload v3');

      const afterR2 = await planner1.getBooking(bookingId);
      expectStatus(afterR2, 200, 'T2-F10-05 get after R2');
      const b2 = extractBooking(afterR2.body);
      expect(b2.status).toBe('UNDER_REVIEW');

      const docs = extractList(b2, 'documents');
      const safetyDocs = docs.filter(
        (d) => String(d.docType ?? d.doc_type) === 'SAFETY_PLAN',
      );
      const versions = safetyDocs
        .map((d) => Number(d.version))
        .sort((a, b) => a - b);
      expect(versions).toEqual([1, 2, 3]);

      const history = extractList(b2, 'statusHistory', 'status_history');
      expect(history.length).toBeGreaterThanOrEqual(4);

      // Approve and verify upload outside SUPPLEMENT_REQUESTED is rejected with 409
      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
        'T2-F10-05 APPROVE',
      );
      const lateUpload = await planner1.uploadBookingDocument(
        bookingId,
        'SUPPLEMENT',
        createSupplementDoc(4, 'pdf'),
        { supplementNote: '승인 후 무단 재업로드 시도' },
      );
      assertErrorEnvelope(
        lateUpload,
        409,
        'T2-F10-05 upload outside SUPPLEMENT_REQUESTED',
      );
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F10-06: EC-18 confidential doc download enforces 401/403 RBAC and upload rejects disallowed .exe MIME', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');
    const { client: partner1 } = await loginAs('partner1');
    const { client: partner2 } = await loginAs('partner2');
    const anon = await createAnonymousClient();
    const slotDate = allocateDate('T2', 19, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'EVENING',
      });
      expectStatus(createRes, 201, 'T2-F10-06 create booking');
      const bookingId = extractId(createRes.body);

      const detailRes = await planner1.getBooking(bookingId);
      expectStatus(detailRes, 200, 'T2-F10-06 get booking');
      const docs = extractList(extractBooking(detailRes.body), 'documents');
      expect(docs.length).toBeGreaterThanOrEqual(4);
      const docId = extractId(docs[0]);

      assertErrorEnvelope(
        await anon.downloadBookingDocument(bookingId, docId),
        401,
        'T2-F10-06 anon doc download',
      );
      assertErrorEnvelope(
        await planner2.downloadBookingDocument(bookingId, docId),
        403,
        'T2-F10-06 planner2 IDOR doc download',
      );
      assertErrorEnvelope(
        await partner2.downloadBookingDocument(bookingId, docId),
        403,
        'T2-F10-06 partner2 IDOR doc download',
      );

      // Put in SUPPLEMENT_REQUESTED so MIME validation runs (not 409 state block)
      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F10-06 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(bookingId, {
          action: 'REQUEST_SUPPLEMENT',
          reason: '서류 형식 검증',
        }),
        200,
        'T2-F10-06 REQUEST_SUPPLEMENT',
      );

      const exeRes = await planner1.uploadBookingDocument(
        bookingId,
        'SUPPLEMENT',
        createInvalidFile('disallowed_exe'),
        { supplementNote: '악성 실행파일 업로드 시도' },
      );
      assertErrorEnvelope(exeRes, [400, 422], 'T2-F10-06 disallowed exe upload');
    } finally {
      await planner1.dispose();
      await planner2.dispose();
      await partner1.dispose();
      await partner2.dispose();
      await anon.dispose();
    }
  });
});
