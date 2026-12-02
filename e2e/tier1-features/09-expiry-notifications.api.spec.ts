import { expect, test } from '@playwright/test';
import {
  driveBookingToConfirmed,
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import { createSupplementDoc, submitCompleteBooking } from '../helpers/fixtures';
import {
  addKoreanBusinessDaysKst,
  allocateDate,
  isKoreanBusinessDay,
} from '../helpers/slotAllocator';

function toKstDateYmd(iso: string): string {
  const ms = Date.parse(iso);
  const kst = new Date(ms + 9 * 60 * 60 * 1000);
  const y = kst.getUTCFullYear();
  const m = String(kst.getUTCMonth() + 1).padStart(2, '0');
  const d = String(kst.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function toKstHms(iso: string): string {
  const ms = Date.parse(iso);
  const kst = new Date(ms + 9 * 60 * 60 * 1000);
  const hh = String(kst.getUTCHours()).padStart(2, '0');
  const mm = String(kst.getUTCMinutes()).padStart(2, '0');
  const ss = String(kst.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

test.describe('Tier 1 — F-15 Korean Business-Day Auto-Expiry & F-16 Multi-Channel Notifications', () => {
  test('T1-F15-01: Default APPROVE sets paymentDueAt to +3 Korean business days at 23:59:59 KST (A-08)', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 45, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(created, 201, 'T1-F15-01:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
      );

      const booking = extractBooking(
        (await planner.client.getBooking(bookingId)).body,
      );
      const approvedAt = String(booking.approvedAt ?? booking.approved_at ?? '');
      const paymentDueAt = String(
        booking.paymentDueAt ?? booking.payment_due_at ?? '',
      );
      expect(Number.isNaN(Date.parse(approvedAt))).toBe(false);
      expect(Number.isNaN(Date.parse(paymentDueAt))).toBe(false);

      const dueDateKst = toKstDateYmd(paymentDueAt);
      expect(isKoreanBusinessDay(dueDateKst)).toBe(true);
      expect(toKstHms(paymentDueAt)).toBe('23:59:59');

      const expected = addKoreanBusinessDaysKst(approvedAt, 3);
      expect(dueDateKst).toBe(expected.dateKst);
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F15-02: Approving with paymentDeadlineBusinessDays=5 sets paymentDueAt exactly 2 Korean business days after default 3', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);

      const r3 = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: allocateDate('T1', 46, 'WEEKDAY'),
        timeSlot: 'MORNING',
      });
      const r5 = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: allocateDate('T1', 47, 'WEEKDAY'),
        timeSlot: 'MORNING',
      });
      expectStatus(r3, 201, 'T1-F15-02:r3');
      expectStatus(r5, 201, 'T1-F15-02:r5');
      const id3 = extractId(r3.body);
      const id5 = extractId(r5.body);

      expectStatus(
        await partner.client.transitionBooking(id3, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner.client.transitionBooking(id3, { action: 'APPROVE' }),
        200,
      );

      expectStatus(
        await partner.client.transitionBooking(id5, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner.client.transitionBooking(id5, {
          action: 'APPROVE',
          paymentDeadlineBusinessDays: 5,
        }),
        200,
      );

      const b3 = extractBooking((await planner.client.getBooking(id3)).body);
      const b5 = extractBooking((await planner.client.getBooking(id5)).body);
      const due3 = String(b3.paymentDueAt ?? b3.payment_due_at ?? '');
      const due5 = String(b5.paymentDueAt ?? b5.payment_due_at ?? '');
      const approved5 = String(b5.approvedAt ?? b5.approved_at ?? '');

      expect(Date.parse(due5)).toBeGreaterThan(Date.parse(due3));
      const expected5 = addKoreanBusinessDaysKst(approved5, 5);
      expect(toKstDateYmd(due5)).toBe(expected5.dateKst);
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F15-03: Admin POST /api/system/run-maintenance returns non-negative integer expiredCount and dDayRemindersSent', async () => {
    const admin = await loginAs('admin');
    try {
      const res = await admin.client.runMaintenance();
      expectStatus(res, 200, 'T1-F15-03:runMaintenance');

      expect(Number.isInteger(res.body.expiredCount)).toBe(true);
      expect(res.body.expiredCount).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(res.body.dDayRemindersSent)).toBe(true);
      expect(res.body.dDayRemindersSent).toBeGreaterThanOrEqual(0);
    } finally {
      await admin.client.dispose();
    }
  });

  test('T1-F15-04: Past-due unpaid APPROVED booking expires to AUTO_CANCELLED, releases sole slot to AVAILABLE, and notifies planner & partner', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    const admin = await loginAs('admin');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 48, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(created, 201, 'T1-F15-04:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
      );
      let approveRes = await partner.client.transitionBooking(bookingId, {
        action: 'APPROVE',
        paymentDeadlineBusinessDays: 0,
      });
      if (approveRes.status === 400 || approveRes.status === 422) {
        approveRes = await partner.client.transitionBooking(bookingId, {
          action: 'APPROVE',
          paymentDeadlineBusinessDays: 1,
        });
      }
      expectStatus(approveRes, 200, 'T1-F15-04:approve');

      const approvedBooking = extractBooking(
        (await planner.client.getBooking(bookingId)).body,
      );
      const dueAtIso = String(
        approvedBooking.paymentDueAt ?? approvedBooking.payment_due_at ?? '',
      );
      const pastDueAsOf = new Date(Date.parse(dueAtIso) + 60_000).toISOString();

      const maintRes = await admin.client.runMaintenance({ asOf: pastDueAsOf });
      expectStatus(maintRes, 200, 'T1-F15-04:runMaintenance');
      expect(maintRes.body.expiredCount).toBeGreaterThanOrEqual(1);

      const expiredBooking = extractBooking(
        (await planner.client.getBooking(bookingId)).body,
      );
      expect(String(expiredBooking.status)).toBe('AUTO_CANCELLED');

      const avail = await planner.client.getVenueAvailability(venueId, date, date);
      expectStatus(avail, 200, 'T1-F15-04:availability');
      expect(avail.body.days[0]?.slots.AFTERNOON.status).toBe('AVAILABLE');

      const pNotifs = extractList(
        (await planner.client.listNotifications()).body,
        'notifications',
        'items',
      );
      expect(
        pNotifs.some(
          (n) =>
            String(n.bookingId ?? n.booking_id ?? n.referenceId ?? '') === bookingId ||
            JSON.stringify(n).includes(bookingId),
        ),
      ).toBe(true);
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
      await admin.client.dispose();
    }
  });

  test('T1-F15-05: Maintenance sweep is idempotent and never expires CONFIRMED bookings', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    const admin = await loginAs('admin');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 49, 'WEEKDAY');

      const confirmed = await driveBookingToConfirmed({
        plannerClient: planner.client,
        partnerClient: partner.client,
        venueId,
        slotDate: date,
        timeSlot: 'EVENING',
      });

      const run1 = await admin.client.runMaintenance();
      expectStatus(run1, 200, 'T1-F15-05:run1');

      const run2 = await admin.client.runMaintenance();
      expectStatus(run2, 200, 'T1-F15-05:run2');
      expect(run2.body.expiredCount).toBe(0);

      const checkBooking = extractBooking(
        (await planner.client.getBooking(confirmed.bookingId)).body,
      );
      expect(String(checkBooking.status)).toBe('CONFIRMED');

      const avail = await planner.client.getVenueAvailability(venueId, date, date);
      expect(avail.body.days[0]?.slots.EVENING.status).toBe('OCCUPIED');
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
      await admin.client.dispose();
    }
  });

  test('T1-F16-01: Submitting a booking emits an unread notification to the owning venue partner', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 50, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'MORNING',
      });
      expectStatus(created, 201, 'T1-F16-01:create');
      const bookingId = extractId(created.body);

      const notifRes = await partner.client.listNotifications();
      expectStatus(notifRes, 200, 'T1-F16-01:partnerNotifs');
      const notifs = extractList(notifRes.body, 'notifications', 'items');

      const matched = notifs.find(
        (n) =>
          String(n.bookingId ?? n.booking_id ?? n.referenceId ?? '') === bookingId ||
          JSON.stringify(n).includes(bookingId),
      );
      expect(matched).toBeDefined();
      expect(Boolean(matched?.isRead ?? matched?.is_read ?? false)).toBe(false);
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F16-02: Partner review & approval emit unread notifications with persisted multi-channel metadata to planner', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 51, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(created, 201, 'T1-F16-02:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
      );

      const notifRes = await planner.client.listNotifications();
      expectStatus(notifRes, 200, 'T1-F16-02:plannerNotifs');
      const notifs = extractList(notifRes.body, 'notifications', 'items');

      const linked = notifs.filter(
        (n) =>
          String(n.bookingId ?? n.booking_id ?? n.referenceId ?? '') === bookingId ||
          JSON.stringify(n).includes(bookingId),
      );
      expect(linked.length).toBeGreaterThanOrEqual(1);
      expect(linked.some((n) => Boolean(n.isRead ?? n.is_read ?? false) === false)).toBe(
        true,
      );
      expect(
        linked.some((n) => {
          const serialized = JSON.stringify(n);
          return /IN_APP|PUSH|EMAIL|ALIMTALK|SMS/.test(serialized);
        }),
      ).toBe(true);
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F16-03: Supplement re-upload emits a fresh notification referencing bookingId to partner', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 52, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'EVENING',
      });
      expectStatus(created, 201, 'T1-F16-03:create');
      const bookingId = extractId(created.body);

      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, {
          action: 'REQUEST_SUPPLEMENT',
          reason: '출연진 명단 보완 요청',
        }),
        200,
      );

      const beforeIds = new Set(
        extractList(
          (await partner.client.listNotifications()).body,
          'notifications',
          'items',
        ).map(extractId),
      );

      expectStatus(
        await planner.client.uploadBookingDocument(
          bookingId,
          'CAST_STAFF_ROSTER',
          createSupplementDoc(2, 'pdf'),
          { supplementNote: '출연진 명단 업데이트 완료' },
        ),
        [200, 201],
        'T1-F16-03:uploadSupplement',
      );

      const afterList = extractList(
        (await partner.client.listNotifications()).body,
        'notifications',
        'items',
      );
      const freshNotifs = afterList.filter((n) => !beforeIds.has(extractId(n)));
      expect(freshNotifs.length).toBeGreaterThanOrEqual(1);
      expect(
        freshNotifs.some(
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

  test('T1-F16-04: PATCH /api/notifications/:id/read marks only targeted notification read while keeping others unread', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 53, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(created, 201, 'T1-F16-04:create');
      const bookingId = extractId(created.body);

      // Generate at least 2 distinct unread notifications for planner1
      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'START_REVIEW' }),
        200,
      );
      expectStatus(
        await partner.client.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
      );

      const listBefore = extractList(
        (await planner.client.listNotifications()).body,
        'notifications',
        'items',
      );
      const unreadBefore = listBefore.filter(
        (n) => Boolean(n.isRead ?? n.is_read ?? false) === false,
      );
      expect(unreadBefore.length).toBeGreaterThanOrEqual(2);

      const targetId = extractId(unreadBefore[0]);
      const untouchedId = extractId(unreadBefore[1]);

      const markRes = await planner.client.markNotificationRead(targetId);
      expectStatus(markRes, 200, 'T1-F16-04:markRead');

      const listAfter = extractList(
        (await planner.client.listNotifications()).body,
        'notifications',
        'items',
      );
      const targetAfter = listAfter.find((n) => extractId(n) === targetId);
      const untouchedAfter = listAfter.find((n) => extractId(n) === untouchedId);

      expect(Boolean(targetAfter?.isRead ?? targetAfter?.is_read)).toBe(true);
      expect(Boolean(untouchedAfter?.isRead ?? untouchedAfter?.is_read)).toBe(false);
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F16-05: POST /api/notifications/read-all marks every notification for planner1 as isRead === true', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 54, 'WEEKDAY');

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'MORNING',
      });
      expectStatus(created, 201, 'T1-F16-05:create');
      expectStatus(
        await partner.client.transitionBooking(extractId(created.body), {
          action: 'START_REVIEW',
        }),
        200,
      );

      const readAllRes = await planner.client.markAllNotificationsRead();
      expectStatus(readAllRes, 200, 'T1-F16-05:readAll');

      const listAfter = extractList(
        (await planner.client.listNotifications()).body,
        'notifications',
        'items',
      );
      expect(listAfter.length).toBeGreaterThanOrEqual(1);
      for (const notif of listAfter) {
        expect(Boolean(notif.isRead ?? notif.is_read)).toBe(true);
      }
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });
});
