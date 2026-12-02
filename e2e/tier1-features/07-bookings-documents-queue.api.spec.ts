import { Buffer } from 'node:buffer';
import { expect, test } from '@playwright/test';
import {
  createApprovedTestVenue,
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  extractQueueNumber,
  extractVenue,
  findCheongjuVenue,
  findVenueByLateNightFlag,
  loginAs,
} from '../helpers/api';
import { MANDATORY_DOC_TYPES, SCHEDULE_PHASES } from '../helpers/constants';
import {
  createFourMandatoryDocs,
  createSupplementDoc,
  submitCompleteBooking,
} from '../helpers/fixtures';
import { allocateDate, uniqueTag } from '../helpers/slotAllocator';

function getBookingDocs(booking: Record<string, unknown>): Array<Record<string, unknown>> {
  return (booking.documents ?? []) as Array<Record<string, unknown>>;
}

test.describe('Tier 1 — F-09 Rental Application, F-10 Documents/Supplements & F-11 FIFO Queueing', () => {
  test('T1-F09-01: Full application creates SUBMITTED booking with Korean title, 4 schedule phases, and queueNumber >= 1', async () => {
    const planner = await loginAs('planner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 13, 'WEEKDAY');
      const title = `청주 가을 오케스트라 갈라_${uniqueTag('f09-01')}`;

      const res = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: date,
        timeSlot: 'EVENING',
        performanceTitle: title,
      });
      expectStatus(res, 201, 'T1-F09-01:createBooking');
      const booking = extractBooking(res.body);
      const qNum = extractQueueNumber(res.body);

      expect(String(booking.status)).toBe('SUBMITTED');
      expect(String(booking.performanceTitle ?? booking.performance_title)).toBe(title);
      expect(qNum).toBeGreaterThanOrEqual(1);

      const detailRes = await planner.client.getBooking(extractId(res.body));
      expectStatus(detailRes, 200, 'T1-F09-01:getBooking');
      const fullBooking = extractBooking(detailRes.body);
      const segments = (fullBooking.scheduleSegments ??
        fullBooking.schedule_segments ??
        []) as Array<Record<string, unknown>>;
      const phaseNames = segments.map((s) => String(s.phase ?? ''));
      for (const phase of SCHEDULE_PHASES) {
        expect(phaseNames).toContain(phase);
      }
    } finally {
      await planner.client.dispose();
    }
  });

  test('T1-F09-02: Booking with 2 ancillary items computes exact ancillary sum, 10% VAT, totalFeeKrw, and 30% depositFeeKrw', async () => {
    const planner = await loginAs('planner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const vRes = await planner.client.getVenue(venueId);
      expectStatus(vRes, 200, 'T1-F09-02:getVenue');
      const venue = extractVenue(vRes.body);

      const fees = (venue.ancillaryFees ?? venue.ancillary_fees ?? []) as Array<
        Record<string, unknown>
      >;
      expect(fees.length).toBeGreaterThanOrEqual(2);

      const feeA = fees[0];
      const feeB = fees[1];
      const expectedAncillary =
        Number(feeA.unitPriceKrw ?? feeA.unit_price_krw) * 1 +
        Number(feeB.unitPriceKrw ?? feeB.unit_price_krw) * 2;
      expect(expectedAncillary).toBeGreaterThan(0);

      const date = allocateDate('T1', 14, 'WEEKDAY');
      const res = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: date,
        timeSlot: 'AFTERNOON',
        ancillaryItems: [
          { feeId: extractId(feeA), quantity: 1 },
          { feeId: extractId(feeB), quantity: 2 },
        ],
      });
      expectStatus(res, 201, 'T1-F09-02:createBooking');
      const b = extractBooking(res.body);

      const base = Number(b.baseFeeKrw ?? b.base_fee_krw);
      const anc = Number(b.ancillaryFeeKrw ?? b.ancillary_fee_krw);
      const vat = Number(b.vatKrw ?? b.vat_krw);
      const total = Number(b.totalFeeKrw ?? b.total_fee_krw);
      const deposit = Number(b.depositFeeKrw ?? b.deposit_fee_krw);

      expect(anc).toBe(expectedAncillary);
      expect(vat).toBe(Math.round((base + anc) * 0.1));
      expect(total).toBe(base + anc + vat);
      expect(deposit).toBe(Math.round(total * 0.3));
    } finally {
      await planner.client.dispose();
    }
  });

  test('T1-F09-03: Booking LATE_NIGHT_SETUP succeeds on a venue with allowLateNightWork=true and marks slot PENDING', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    const admin = await loginAs('admin');
    try {
      let venue = await findVenueByLateNightFlag(planner.client, true);
      if (!venue) {
        const created = await createApprovedTestVenue(
          partner.client,
          admin.client,
          {
            restrictions: {
              allowLateNightWork: true,
              noiseRestriction: '22시 이후 저소음 셋업 허용',
              allowFirePyro: false,
              allowConfetti: false,
              allowFoodBeverage: false,
              rentalPolicyText: '심야 셋업 허용',
              paymentDeadlineBusinessDays: 3,
            },
          },
        );
        venue = created.venue;
      }

      const venueId = extractId(venue);
      const date = allocateDate('T1', 15, 'WEEKDAY');
      const res = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: date,
        timeSlot: 'LATE_NIGHT_SETUP',
      });
      expectStatus(res, 201, 'T1-F09-03:createLateNight');
      expect(String(extractBooking(res.body).status)).toBe('SUBMITTED');

      const avail = await planner.client.getVenueAvailability(venueId, date, date);
      expectStatus(avail, 200, 'T1-F09-03:availability');
      expect(avail.body.days[0]?.slots.LATE_NIGHT_SETUP.status).toBe('PENDING');
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
      await admin.client.dispose();
    }
  });

  test('T1-F09-04: FULL_DAY application assigns queue numbers and flips MORNING, AFTERNOON, EVENING, and FULL_DAY to PENDING', async () => {
    const planner = await loginAs('planner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 16, 'WEEKDAY');

      const res = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: date,
        timeSlot: 'FULL_DAY',
      });
      expectStatus(res, 201, 'T1-F09-04:fullDayBooking');
      expect(extractQueueNumber(res.body)).toBeGreaterThanOrEqual(1);

      const avail = await planner.client.getVenueAvailability(venueId, date, date);
      expectStatus(avail, 200, 'T1-F09-04:availability');
      const day = avail.body.days.find((d) => d.date === date)!;

      for (const s of ['MORNING', 'AFTERNOON', 'EVENING', 'FULL_DAY'] as const) {
        expect(day.slots[s].status).toBe('PENDING');
        expect(day.slots[s].queueCount).toBeGreaterThanOrEqual(1);
      }
    } finally {
      await planner.client.dispose();
    }
  });

  test('T1-F09-05: Created booking is listed for both owning planner and venue partner with complete detail payload', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 17, 'WEEKDAY');

      const res = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: date,
        timeSlot: 'MORNING',
      });
      expectStatus(res, 201, 'T1-F09-05:create');
      const bookingId = extractId(res.body);

      const plannerList = await planner.client.listBookings();
      expectStatus(plannerList, 200, 'T1-F09-05:plannerList');
      expect(
        extractList(plannerList.body, 'bookings', 'items').some(
          (b) => extractId(b) === bookingId,
        ),
      ).toBe(true);

      const partnerList = await partner.client.listBookings({ venueId });
      expectStatus(partnerList, 200, 'T1-F09-05:partnerList');
      expect(
        extractList(partnerList.body, 'bookings', 'items').some(
          (b) => extractId(b) === bookingId,
        ),
      ).toBe(true);

      for (const [role, client] of [
        ['planner', planner.client],
        ['partner', partner.client],
      ] as const) {
        const det = await client.getBooking(bookingId);
        expectStatus(det, 200, `T1-F09-05:detail(${role})`);
        const b = extractBooking(det.body);
        expect(extractId(b)).toBe(bookingId);
        expect(Number(b.totalFeeKrw ?? b.total_fee_krw)).toBeGreaterThan(0);
        expect(getBookingDocs(b).length).toBeGreaterThanOrEqual(4);
      }
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F10-01: Submitted booking stores all 4 mandatory document types at version 1 with filenames and positive byte sizes', async () => {
    const planner = await loginAs('planner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 18, 'WEEKDAY');

      const res = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'MORNING',
      });
      expectStatus(res, 201, 'T1-F10-01:create');
      const bookingId = extractId(res.body);

      const detailRes = await planner.client.getBooking(bookingId);
      expectStatus(detailRes, 200, 'T1-F10-01:getBooking');
      const docs = getBookingDocs(extractBooking(detailRes.body));

      for (const docType of MANDATORY_DOC_TYPES) {
        const doc = docs.find(
          (d) => String(d.docType ?? d.doc_type) === docType,
        );
        expect(doc, `Missing document ${docType}`).toBeDefined();
        expect(Number(doc?.version ?? 1)).toBe(1);
        expect(
          String(
            doc?.originalFilename ?? doc?.original_filename ?? doc?.fileName ?? doc?.filename ?? '',
          ).length,
        ).toBeGreaterThan(0);
        expect(
          Number(doc?.fileSizeBytes ?? doc?.file_size_bytes ?? doc?.size ?? 0),
        ).toBeGreaterThan(0);
      }
    } finally {
      await planner.client.dispose();
    }
  });

  test('T1-F10-02: Owning planner downloads PERFORMANCE_PROPOSAL matching uploaded bytes and PDF MIME type', async () => {
    const planner = await loginAs('planner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 19, 'WEEKDAY');
      const customDocs = createFourMandatoryDocs('t1-f10-02');

      const res = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'AFTERNOON',
        docsOverride: customDocs,
      });
      expectStatus(res, 201, 'T1-F10-02:create');
      const bookingId = extractId(res.body);

      const detailRes = await planner.client.getBooking(bookingId);
      expectStatus(detailRes, 200, 'T1-F10-02:detail');
      const docs = getBookingDocs(extractBooking(detailRes.body));
      const proposal = docs.find(
        (d) => String(d.docType ?? d.doc_type) === 'PERFORMANCE_PROPOSAL',
      );
      expect(proposal).toBeDefined();

      const dlRes = await planner.client.downloadBookingDocument(
        bookingId,
        extractId(proposal!),
      );
      expectStatus(dlRes, 200, 'T1-F10-02:download');
      expect(dlRes.headers['content-type'] ?? '').toContain('application/pdf');
      expect(Buffer.compare(dlRes.buffer!, customDocs.PERFORMANCE_PROPOSAL.buffer)).toBe(
        0,
      );
    } finally {
      await planner.client.dispose();
    }
  });

  test('T1-F10-03: Owning venue partner AND admin both download booking confidential document with exact bytes', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    const admin = await loginAs('admin');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 20, 'WEEKDAY');
      const customDocs = createFourMandatoryDocs('t1-f10-03');

      const res = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'EVENING',
        docsOverride: customDocs,
      });
      expectStatus(res, 201, 'T1-F10-03:create');
      const bookingId = extractId(res.body);

      const detailRes = await planner.client.getBooking(bookingId);
      const proposal = getBookingDocs(extractBooking(detailRes.body)).find(
        (d) => String(d.docType ?? d.doc_type) === 'PERFORMANCE_PROPOSAL',
      )!;
      const docId = extractId(proposal);

      const partnerDl = await partner.client.downloadBookingDocument(
        bookingId,
        docId,
      );
      expectStatus(partnerDl, 200, 'T1-F10-03:partnerDownload');
      expect(
        Buffer.compare(partnerDl.buffer!, customDocs.PERFORMANCE_PROPOSAL.buffer),
      ).toBe(0);

      const adminDl = await admin.client.downloadBookingDocument(bookingId, docId);
      expectStatus(adminDl, 200, 'T1-F10-03:adminDownload');
      expect(
        Buffer.compare(adminDl.buffer!, customDocs.PERFORMANCE_PROPOSAL.buffer),
      ).toBe(0);
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
      await admin.client.dispose();
    }
  });

  test('T1-F10-04: Re-uploading supplement doc during SUPPLEMENT_REQUESTED auto-transitions to UNDER_REVIEW and notifies partner', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 21, 'WEEKDAY');

      const createRes = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(createRes, 201, 'T1-F10-04:create');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, {
          action: 'START_REVIEW',
        }),
        200,
        'T1-F10-04:startReview',
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, {
          action: 'REQUEST_SUPPLEMENT',
          reason: '안전관리계획서 비상대피 동선 보완 필요',
        }),
        200,
        'T1-F10-04:requestSupplement',
      );

      const beforeNotifs = await partner.client.listNotifications();
      const beforeCount = extractList(
        beforeNotifs.body,
        'notifications',
        'items',
      ).length;

      const uploadRes = await planner.client.uploadBookingDocument(
        bookingId,
        'SAFETY_PLAN',
        createSupplementDoc(2, 'pdf'),
        { supplementNote: '비상대피도 보완본 제출합니다.' },
      );
      expectStatus(uploadRes, [200, 201], 'T1-F10-04:uploadSupplement');

      const afterBooking = await planner.client.getBooking(bookingId);
      expectStatus(afterBooking, 200, 'T1-F10-04:getBooking');
      expect(String(extractBooking(afterBooking.body).status)).toBe('UNDER_REVIEW');

      const afterNotifs = await partner.client.listNotifications();
      expectStatus(afterNotifs, 200, 'T1-F10-04:partnerNotifs');
      const notifs = extractList(afterNotifs.body, 'notifications', 'items');
      expect(notifs.length).toBeGreaterThan(beforeCount);
      expect(
        notifs.some(
          (n) =>
            String(n.bookingId ?? n.booking_id ?? n.referenceId ?? '') === bookingId ||
            JSON.stringify(n).includes(bookingId),
        ),
      ).toBe(true);
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F10-05: Supplement re-upload retains both v1 and v2 versions and preserves statusHistory transition and note', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 22, 'WEEKDAY');

      const createRes = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'MORNING',
      });
      expectStatus(createRes, 201, 'T1-F10-05:create');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, {
          action: 'START_REVIEW',
        }),
        200,
        'T1-F10-05:startReview',
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, {
          action: 'REQUEST_SUPPLEMENT',
          reason: '안전관리계획서 수정 요청',
        }),
        200,
        'T1-F10-05:requestSupplement',
      );

      const note = '안전요원 배치표 추가 보완 완료';
      expectStatus(
        await planner.client.uploadBookingDocument(
          bookingId,
          'SAFETY_PLAN',
          createSupplementDoc(2, 'pdf'),
          { supplementNote: note },
        ),
        [200, 201],
        'T1-F10-05:uploadV2',
      );

      const det = await planner.client.getBooking(bookingId);
      expectStatus(det, 200, 'T1-F10-05:detail');
      const booking = extractBooking(det.body);

      const safetyDocs = getBookingDocs(booking)
        .filter((d) => String(d.docType ?? d.doc_type) === 'SAFETY_PLAN')
        .map((d) => Number(d.version))
        .sort((a, b) => a - b);
      expect(safetyDocs).toEqual([1, 2]);

      const history = (booking.statusHistory ??
        booking.status_history ??
        []) as Array<Record<string, unknown>>;
      const reuploadTransition = history.find(
        (h) =>
          String(h.fromStatus ?? h.from_status) === 'SUPPLEMENT_REQUESTED' &&
          String(h.toStatus ?? h.to_status) === 'UNDER_REVIEW',
      );
      expect(reuploadTransition).toBeDefined();
      expect(JSON.stringify(reuploadTransition)).toContain(note);
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F11-01: First applicant on open slot receives queueNumber === 1 and flips slot AVAILABLE -> PENDING', async () => {
    const planner = await loginAs('planner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 23, 'WEEKDAY');

      const before = await planner.client.getVenueAvailability(venueId, date, date);
      expectStatus(before, 200, 'T1-F11-01:before');
      expect(before.body.days[0]?.slots.AFTERNOON.status).toBe('AVAILABLE');

      const res = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(res, 201, 'T1-F11-01:create');
      expect(extractQueueNumber(res.body)).toBe(1);

      const after = await planner.client.getVenueAvailability(venueId, date, date);
      expectStatus(after, 200, 'T1-F11-01:after');
      expect(after.body.days[0]?.slots.AFTERNOON.status).toBe('PENDING');
      expect(after.body.days[0]?.slots.AFTERNOON.queueCount).toBe(1);
    } finally {
      await planner.client.dispose();
    }
  });

  test('T1-F11-02: Two distinct planners applying on identical slot receive monotonic queueNumbers 1 and 2', async () => {
    const planner1 = await loginAs('planner1');
    const planner2 = await loginAs('planner2');
    try {
      const cheongju = await findCheongjuVenue(planner1.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 24, 'WEEKDAY');

      const r1 = await submitCompleteBooking(planner1.client, {
        venueId,
        slotDate: date,
        timeSlot: 'EVENING',
      });
      expectStatus(r1, 201, 'T1-F11-02:p1');
      expect(extractQueueNumber(r1.body)).toBe(1);

      const r2 = await submitCompleteBooking(planner2.client, {
        venueId,
        slotDate: date,
        timeSlot: 'EVENING',
      });
      expectStatus(r2, 201, 'T1-F11-02:p2');
      expect(extractQueueNumber(r2.body)).toBe(2);

      const avail = await planner1.client.getVenueAvailability(venueId, date, date);
      expectStatus(avail, 200, 'T1-F11-02:availability');
      expect(avail.body.days[0]?.slots.EVENING.status).toBe('PENDING');
      expect(avail.body.days[0]?.slots.EVENING.queueCount).toBe(2);
    } finally {
      await planner1.client.dispose();
      await planner2.client.dispose();
    }
  });

  test('T1-F11-03: Partner review queue returns #1 strictly before #2 ordered by queue_number ASC', async () => {
    const planner1 = await loginAs('planner1');
    const planner2 = await loginAs('planner2');
    const partner1 = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner1.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 25, 'WEEKDAY');

      const r1 = await submitCompleteBooking(planner1.client, {
        venueId,
        slotDate: date,
        timeSlot: 'MORNING',
      });
      expectStatus(r1, 201, 'T1-F11-03:p1');
      const id1 = extractId(r1.body);

      const r2 = await submitCompleteBooking(planner2.client, {
        venueId,
        slotDate: date,
        timeSlot: 'MORNING',
      });
      expectStatus(r2, 201, 'T1-F11-03:p2');
      const id2 = extractId(r2.body);

      const listRes = await partner1.client.listBookings({ venueId });
      expectStatus(listRes, 200, 'T1-F11-03:partnerBookings');
      const bookings = extractList(listRes.body, 'bookings', 'items');

      const idx1 = bookings.findIndex((b) => extractId(b) === id1);
      const idx2 = bookings.findIndex((b) => extractId(b) === id2);
      expect(idx1).toBeGreaterThanOrEqual(0);
      expect(idx2).toBeGreaterThanOrEqual(0);
      expect(idx1).toBeLessThan(idx2);
    } finally {
      await planner1.client.dispose();
      await planner2.client.dispose();
      await partner1.client.dispose();
    }
  });

  test('T1-F11-04: Rejecting #1 while #2 remains active keeps slot PENDING with queueCount === 1 (A-06)', async () => {
    const planner1 = await loginAs('planner1');
    const planner2 = await loginAs('planner2');
    const partner1 = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner1.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 26, 'WEEKDAY');

      const r1 = await submitCompleteBooking(planner1.client, {
        venueId,
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(r1, 201, 'T1-F11-04:p1');
      const id1 = extractId(r1.body);

      const r2 = await submitCompleteBooking(planner2.client, {
        venueId,
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(r2, 201, 'T1-F11-04:p2');

      expectStatus(
        await partner1.client.transitionBooking(id1, { action: 'START_REVIEW' }),
        200,
        'T1-F11-04:review1',
      );
      expectStatus(
        await partner1.client.transitionBooking(id1, {
          action: 'REJECT',
          reason: '안전 기준 미달로 1순위 반려',
        }),
        200,
        'T1-F11-04:reject1',
      );

      const b1 = await planner1.client.getBooking(id1);
      expect(String(extractBooking(b1.body).status)).toBe('REJECTED');

      const avail = await partner1.client.getVenueAvailability(venueId, date, date);
      expectStatus(avail, 200, 'T1-F11-04:availability');
      expect(avail.body.days[0]?.slots.AFTERNOON.status).toBe('PENDING');
      expect(avail.body.days[0]?.slots.AFTERNOON.queueCount).toBe(1);
    } finally {
      await planner1.client.dispose();
      await planner2.client.dispose();
      await partner1.client.dispose();
    }
  });

  test('T1-F11-05: Rejecting BOTH #1 and #2 reverts slot cleanly to AVAILABLE with queueCount === 0', async () => {
    const planner1 = await loginAs('planner1');
    const planner2 = await loginAs('planner2');
    const partner1 = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner1.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 27, 'WEEKDAY');

      const r1 = await submitCompleteBooking(planner1.client, {
        venueId,
        slotDate: date,
        timeSlot: 'EVENING',
      });
      const r2 = await submitCompleteBooking(planner2.client, {
        venueId,
        slotDate: date,
        timeSlot: 'EVENING',
      });
      expectStatus(r1, 201, 'T1-F11-05:p1');
      expectStatus(r2, 201, 'T1-F11-05:p2');
      const id1 = extractId(r1.body);
      const id2 = extractId(r2.body);

      for (const id of [id1, id2]) {
        expectStatus(
          await partner1.client.transitionBooking(id, { action: 'START_REVIEW' }),
          200,
          `T1-F11-05:start(${id})`,
        );
        expectStatus(
          await partner1.client.transitionBooking(id, {
            action: 'REJECT',
            reason: '심사 반려 처리',
          }),
          200,
          `T1-F11-05:reject(${id})`,
        );
      }

      const avail = await partner1.client.getVenueAvailability(venueId, date, date);
      expectStatus(avail, 200, 'T1-F11-05:availability');
      expect(avail.body.days[0]?.slots.EVENING.status).toBe('AVAILABLE');
      expect(avail.body.days[0]?.slots.EVENING.queueCount).toBe(0);
    } finally {
      await planner1.client.dispose();
      await planner2.client.dispose();
      await partner1.client.dispose();
    }
  });
});
