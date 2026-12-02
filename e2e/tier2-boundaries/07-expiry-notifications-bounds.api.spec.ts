import { expect, test } from '@playwright/test';
import {
  assertErrorEnvelope,
  createAnonymousClient,
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import { submitCompleteBooking } from '../helpers/fixtures';
import {
  KR_HOLIDAYS,
  T2_WEEKDAY_HOLIDAYS,
  addKoreanBusinessDaysKst,
  allocateDate,
  isKoreanBusinessDay,
  uniqueTag,
} from '../helpers/slotAllocator';

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

function toKstDateYmd(isoStr: string): string {
  const ms = Date.parse(isoStr);
  expect(Number.isNaN(ms)).toBe(false);
  const d = new Date(ms + KST_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

test.describe('Tier 2 Boundaries — Auto-Expiry & Multi-Channel Notifications (F-15, F-16)', () => {
  test('T2-F15-01: EC-07 business-day deadlines (1, 3, 7, 14 days) skip weekends and Korean statutory holidays', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const spans = [
      { days: 1, date: allocateDate('T2', 46, 'WEEKDAY') },
      { days: 3, date: allocateDate('T2', 47, 'WEEKDAY') },
      { days: 7, date: allocateDate('T2', 48, 'WEEKDAY') },
      { days: 14, date: allocateDate('T2', 49, 'WEEKDAY') },
    ] as const;

    try {
      // Confirm reserved Tier 2 weekday holidays are recognized as non-business days
      for (const holiday of T2_WEEKDAY_HOLIDAYS) {
        expect(isKoreanBusinessDay(holiday, KR_HOLIDAYS)).toBe(false);
      }

      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      for (const span of spans) {
        const createRes = await submitCompleteBooking(planner1, {
          venueId,
          slotDate: span.date,
          timeSlot: 'MORNING',
        });
        expectStatus(createRes, 201, `T2-F15-01 create span=${span.days}`);
        const bookingId = extractId(createRes.body);

        expectStatus(
          await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
          200,
          `T2-F15-01 START_REVIEW span=${span.days}`,
        );
        const approveRes = await partner1.transitionBooking(bookingId, {
          action: 'APPROVE',
          paymentDeadlineBusinessDays: span.days,
        });
        expectStatus(approveRes, 200, `T2-F15-01 APPROVE span=${span.days}`);

        const detailRes = await planner1.getBooking(bookingId);
        expectStatus(detailRes, 200, `T2-F15-01 get booking span=${span.days}`);
        const booking = extractBooking(detailRes.body);

        const approvedAt = String(
          booking.approvedAt ?? booking.approved_at ?? new Date().toISOString(),
        );
        const paymentDueAt = String(
          booking.paymentDueAt ?? booking.payment_due_at ?? '',
        );
        expect(paymentDueAt.length).toBeGreaterThan(0);

        const dueKstDate = toKstDateYmd(paymentDueAt);
        expect(isKoreanBusinessDay(dueKstDate, KR_HOLIDAYS)).toBe(true);

        const expected = addKoreanBusinessDaysKst(
          approvedAt,
          span.days,
          KR_HOLIDAYS,
        );
        expect(dueKstDate).toBe(expected.dateKst);

        // Verify cutoff falls at 23:59:59 KST (within 60s tolerance for ms rounding)
        const actualMs = Date.parse(paymentDueAt);
        expect(Math.abs(actualMs - expected.cutoffUtcMs)).toBeLessThanOrEqual(
          60_000,
        );
      }
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F15-02: partially completed CONTRACT_SIGNED booking without payment still expires to AUTO_CANCELLED', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const { client: admin } = await loginAs('admin');
    const slotDate = allocateDate('T2', 50, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const createRes = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(createRes, 201, 'T2-F15-02 create booking');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F15-02 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(bookingId, {
          action: 'APPROVE',
          paymentDeadlineBusinessDays: 1,
        }),
        200,
        'T2-F15-02 APPROVE',
      );

      // Planner signs e-contract but does NOT pay
      expectStatus(
        await planner1.signContract(bookingId),
        [200, 201],
        'T2-F15-02 signContract without payment',
      );

      const signedRes = await planner1.getBooking(bookingId);
      expectStatus(signedRes, 200, 'T2-F15-02 get CONTRACT_SIGNED booking');
      const signedBooking = extractBooking(signedRes.body);
      expect(signedBooking.status).toBe('CONTRACT_SIGNED');
      const dueIso = String(
        signedBooking.paymentDueAt ?? signedBooking.payment_due_at,
      );
      expect(dueIso).toBeTruthy();

      // Advance maintenance sweep clock past paymentDueAt
      const asOfAfterDue = new Date(
        Date.parse(dueIso) + 2 * 60 * 60 * 1000,
      ).toISOString();
      const maintRes = await admin.runMaintenance({ asOf: asOfAfterDue });
      expectStatus(maintRes, 200, 'T2-F15-02 runMaintenance');
      expect(maintRes.body.expiredCount).toBeGreaterThanOrEqual(1);

      const afterRes = await planner1.getBooking(bookingId);
      expectStatus(afterRes, 200, 'T2-F15-02 get expired booking');
      expect(extractBooking(afterRes.body).status).toBe('AUTO_CANCELLED');

      const availRes = await planner1.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availRes, 200, 'T2-F15-02 verify slot released');
      const slot = availRes.body.days.find((d) => d.date === slotDate)?.slots
        .AFTERNOON;
      expect(slot?.status).toBe('AVAILABLE');
      expect(slot?.queueCount).toBe(0);
    } finally {
      await planner1.dispose();
      await partner1.dispose();
      await admin.dispose();
    }
  });

  test('T2-F15-03: EC-04 expiring #1 via maintenance keeps slot PENDING while #2 remains active in queue', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');
    const { client: partner1 } = await loginAs('partner1');
    const { client: admin } = await loginAs('admin');
    const slotDate = allocateDate('T2', 51, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const b1Res = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
      });
      expectStatus(b1Res, 201, 'T2-F15-03 #1 submit');
      const b1Id = extractId(b1Res.body);

      const b2Res = await submitCompleteBooking(planner2, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
      });
      expectStatus(b2Res, 201, 'T2-F15-03 #2 submit');
      const b2Id = extractId(b2Res.body);

      expectStatus(
        await partner1.transitionBooking(b1Id, { action: 'START_REVIEW' }),
        200,
        'T2-F15-03 #1 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(b1Id, {
          action: 'APPROVE',
          paymentDeadlineBusinessDays: 1,
        }),
        200,
        'T2-F15-03 #1 APPROVE',
      );

      const b1Detail = await planner1.getBooking(b1Id);
      const dueIso = String(
        extractBooking(b1Detail.body).paymentDueAt ??
          extractBooking(b1Detail.body).payment_due_at,
      );
      const asOfAfterDue = new Date(
        Date.parse(dueIso) + 2 * 60 * 60 * 1000,
      ).toISOString();

      const maintRes = await admin.runMaintenance({ asOf: asOfAfterDue });
      expectStatus(maintRes, 200, 'T2-F15-03 runMaintenance');
      expect(maintRes.body.expiredCount).toBeGreaterThanOrEqual(1);

      const [final1, final2, avail] = await Promise.all([
        planner1.getBooking(b1Id),
        planner2.getBooking(b2Id),
        planner1.getVenueAvailability(venueId, slotDate, slotDate),
      ]);
      expectStatus(final1, 200, 'T2-F15-03 final #1');
      expectStatus(final2, 200, 'T2-F15-03 final #2');
      expectStatus(avail, 200, 'T2-F15-03 availability');

      expect(extractBooking(final1.body).status).toBe('AUTO_CANCELLED');
      expect(extractBooking(final2.body).status).toBe('SUBMITTED');

      const slot = avail.body.days.find((d) => d.date === slotDate)?.slots
        .EVENING;
      expect(slot?.status).toBe('PENDING');
      expect(slot?.queueCount).toBe(1);
    } finally {
      await planner1.dispose();
      await planner2.dispose();
      await partner1.dispose();
      await admin.dispose();
    }
  });

  test('T2-F15-04: EC-06 late contract signing and payment after AUTO_CANCELLED return 409/410 and preserve terminal state', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const { client: admin } = await loginAs('admin');
    const slotDate = allocateDate('T2', 52, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);

      const createRes = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'MORNING',
      });
      expectStatus(createRes, 201, 'T2-F15-04 create booking');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F15-04 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(bookingId, {
          action: 'APPROVE',
          paymentDeadlineBusinessDays: 1,
        }),
        200,
        'T2-F15-04 APPROVE',
      );

      const detailRes = await planner1.getBooking(bookingId);
      const dueIso = String(
        extractBooking(detailRes.body).paymentDueAt ??
          extractBooking(detailRes.body).payment_due_at,
      );
      const asOfAfterDue = new Date(
        Date.parse(dueIso) + 2 * 60 * 60 * 1000,
      ).toISOString();

      expectStatus(
        await admin.runMaintenance({ asOf: asOfAfterDue }),
        200,
        'T2-F15-04 expire booking',
      );

      const expiredCheck = await planner1.getBooking(bookingId);
      expect(extractBooking(expiredCheck.body).status).toBe('AUTO_CANCELLED');

      assertErrorEnvelope(
        await planner1.signContract(bookingId),
        [409, 410],
        'T2-F15-04 late signContract on AUTO_CANCELLED',
      );
      assertErrorEnvelope(
        await planner1.payBooking(bookingId, {
          method: 'CARD',
          paymentType: 'DEPOSIT',
        }),
        [409, 410],
        'T2-F15-04 late payBooking on AUTO_CANCELLED',
      );

      const finalCheck = await planner1.getBooking(bookingId);
      expect(extractBooking(finalCheck.body).status).toBe('AUTO_CANCELLED');
    } finally {
      await planner1.dispose();
      await partner1.dispose();
      await admin.dispose();
    }
  });

  test('T2-F15-05: POST /api/system/run-maintenance rejects anonymous (401), planner/partner (403), and wrong maintenance key', async () => {
    const anon = await createAnonymousClient();
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');

    try {
      assertErrorEnvelope(
        await anon.runMaintenance(),
        401,
        'T2-F15-05 anonymous maintenance',
      );
      assertErrorEnvelope(
        await planner1.runMaintenance(),
        403,
        'T2-F15-05 planner maintenance',
      );
      assertErrorEnvelope(
        await partner1.runMaintenance(),
        403,
        'T2-F15-05 partner maintenance',
      );
      assertErrorEnvelope(
        await anon.runMaintenance({ maintenanceKey: 'invalid-wrong-key-999' }),
        [401, 403],
        'T2-F15-05 invalid maintenance key',
      );
    } finally {
      await anon.dispose();
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F16-01: notification endpoints reject anonymous requests with strict 401', async () => {
    const anon = await createAnonymousClient();
    try {
      assertErrorEnvelope(
        await anon.listNotifications(),
        401,
        'T2-F16-01 anon GET /api/notifications',
      );
      assertErrorEnvelope(
        await anon.markNotificationRead('1'),
        401,
        'T2-F16-01 anon PATCH /api/notifications/1/read',
      );
      assertErrorEnvelope(
        await anon.markAllNotificationsRead(),
        401,
        'T2-F16-01 anon POST /api/notifications/read-all',
      );
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F16-02: EC-18 cross-tenant planner2 cannot mark planner1 notification as read (403/404)', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 53, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'MORNING',
        performanceTitle: `알림IDOR_${uniqueTag('t2f1602')}`,
      });
      expectStatus(createRes, 201, 'T2-F16-02 create booking');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F16-02 START_REVIEW to trigger unread planner1 notification',
      );

      const listRes = await planner1.listNotifications();
      expectStatus(listRes, 200, 'T2-F16-02 planner1 list notifications');
      const notifs = extractList(listRes.body, 'notifications', 'items');
      const unread = notifs.find(
        (n) => (n.isRead ?? n.is_read) === false || (n.isRead ?? n.is_read) === 0,
      );
      expect(unread).toBeDefined();
      const targetNotifId = extractId(unread!);

      const idorRes = await planner2.markNotificationRead(targetNotifId);
      assertErrorEnvelope(
        idorRes,
        [403, 404],
        'T2-F16-02 planner2 IDOR markNotificationRead',
      );

      const verifyRes = await planner1.listNotifications();
      expectStatus(verifyRes, 200, 'T2-F16-02 verify unchanged');
      const sameNotif = extractList(verifyRes.body, 'notifications', 'items').find(
        (n) => extractId(n) === targetNotifId,
      );
      expect(sameNotif).toBeDefined();
      expect(Boolean(sameNotif!.isRead ?? sameNotif!.is_read)).toBe(false);
    } finally {
      await planner1.dispose();
      await planner2.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F16-03: PATCH /api/notifications/nonexistent-notif-999/read returns strict 404', async () => {
    const { client: planner1 } = await loginAs('planner1');
    try {
      const res = await planner1.markNotificationRead('nonexistent-notif-999999');
      assertErrorEnvelope(res, 404, 'T2-F16-03 missing notification ID');
    } finally {
      await planner1.dispose();
    }
  });

  test('T2-F16-04: planner2 notification inbox contains zero notifications from planner1 bookings', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 54, 'WEEKDAY');

    try {
      const secretTitle = `NOTIF_ISOLATION_P1_${uniqueTag('t2f1604')}`;
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'AFTERNOON',
        performanceTitle: secretTitle,
      });
      expectStatus(createRes, 201, 'T2-F16-04 create booking');
      const bookingId = extractId(createRes.body);

      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F16-04 START_REVIEW',
      );
      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
        'T2-F16-04 APPROVE',
      );

      const p2Notifs = await planner2.listNotifications();
      expectStatus(p2Notifs, 200, 'T2-F16-04 planner2 notifications');
      const raw = JSON.stringify(p2Notifs.body);
      expect(raw).not.toContain(secretTitle);
      const items = extractList(p2Notifs.body, 'notifications', 'items');
      const leaked = items.filter(
        (n) => String(n.bookingId ?? n.booking_id ?? '') === bookingId,
      );
      expect(leaked).toHaveLength(0);
    } finally {
      await planner1.dispose();
      await planner2.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F16-05: marking notification read twice and calling read-all with 0 unread are both idempotent (200)', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');
    const slotDate = allocateDate('T2', 55, 'WEEKDAY');

    try {
      const cheongju = await findCheongjuVenue(planner1);
      const createRes = await submitCompleteBooking(planner1, {
        venueId: extractId(cheongju),
        slotDate,
        timeSlot: 'MORNING',
      });
      expectStatus(createRes, 201, 'T2-F16-05 create booking');
      const bookingId = extractId(createRes.body);
      expectStatus(
        await partner1.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
        'T2-F16-05 START_REVIEW',
      );

      const listRes = await planner1.listNotifications();
      expectStatus(listRes, 200, 'T2-F16-05 list notifications');
      const items = extractList(listRes.body, 'notifications', 'items');
      expect(items.length).toBeGreaterThan(0);
      const notifId = extractId(items[0]);

      expectStatus(
        await planner1.markNotificationRead(notifId),
        200,
        'T2-F16-05 first mark read',
      );
      expectStatus(
        await planner1.markNotificationRead(notifId),
        200,
        'T2-F16-05 second idempotent mark read',
      );

      expectStatus(
        await planner1.markAllNotificationsRead(),
        200,
        'T2-F16-05 first read-all',
      );
      expectStatus(
        await planner1.markAllNotificationsRead(),
        200,
        'T2-F16-05 second read-all with 0 unread',
      );

      const finalRes = await planner1.listNotifications();
      expectStatus(finalRes, 200, 'T2-F16-05 final list');
      for (const n of extractList(finalRes.body, 'notifications', 'items')) {
        expect(Boolean(n.isRead ?? n.is_read)).toBe(true);
      }
    } finally {
      await planner1.dispose();
      await partner1.dispose();
    }
  });
});
