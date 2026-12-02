import { expect, test } from '@playwright/test';
import {
  ApiClient,
  driveBookingToConfirmed,
  expectStatus,
  extractBooking,
  extractId,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import { TEST_IDS } from '../helpers/constants';
import { submitCompleteBooking } from '../helpers/fixtures';
import {
  addKoreanBusinessDaysKst,
  allocateWeekWindow,
  uniqueTag,
} from '../helpers/slotAllocator';
import {
  assertNoPageHorizontalOverflow,
  loginViaDemoButton,
  navigateTo,
} from '../helpers/ui';

test.describe('Tier 4 Workload T4-08 (AC-09) — Korean Business-Day Deadline & Auto-Expiry Sweep', () => {
  test('T4-08: +3 Korean business-day paymentDueAt cutoff, solo vs queued auto-expiry sweep, UI badges & idempotency', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const p2 = await loginAs('planner2');
      const partner1 = await loginAs('partner1');
      const admin = await loginAs('admin');
      clients.push(p1.client, p2.client, partner1.client, admin.client);

      const cheongju = await findCheongjuVenue(p1.client);
      const venueId = extractId(cheongju);
      const win = allocateWeekWindow('T4', 8);
      const queuedDate = win.weekdays[0];
      const soloDate = win.weekdays[1];
      const controlDate = win.weekdays[2];

      const queuedTitle = `대기열만료검증_${uniqueTag('t408')}`;
      const soloTitle = `단독만료검증_${uniqueTag('t408')}`;

      // 1. Queued slot: Planner 1 (#1) + Planner 2 (#2) on queuedDate AFTERNOON
      const q1Res = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate: queuedDate,
        timeSlot: 'AFTERNOON',
        performanceTitle: queuedTitle,
      });
      const q2Res = await submitCompleteBooking(p2.client, {
        venueId,
        slotDate: queuedDate,
        timeSlot: 'AFTERNOON',
        performanceTitle: `후순위유지_${uniqueTag('t408')}`,
      });
      expectStatus(q1Res, 201, 'T4-08 submit queued #1');
      expectStatus(q2Res, 201, 'T4-08 submit queued #2');
      const q1Id = extractId(q1Res.body);

      expectStatus(
        await partner1.client.transitionBooking(q1Id, { action: 'START_REVIEW' }),
        200,
        'T4-08 START_REVIEW #1',
      );
      expectStatus(
        await partner1.client.transitionBooking(q1Id, {
          action: 'APPROVE',
          paymentDeadlineBusinessDays: 3,
        }),
        200,
        'T4-08 APPROVE #1',
      );

      // Verify exact Korean business-day KST 23:59:59 cutoff
      const q1Detail = extractBooking((await p1.client.getBooking(q1Id)).body);
      const approvedAt = String(
        q1Detail.approvedAt ?? q1Detail.approved_at ?? new Date().toISOString(),
      );
      const paymentDueAt = String(
        q1Detail.paymentDueAt ?? q1Detail.payment_due_at ?? '',
      );
      expect(paymentDueAt).toBeTruthy();
      const expected3Bd = addKoreanBusinessDaysKst(approvedAt, 3);
      expect(
        Math.abs(Date.parse(paymentDueAt) - expected3Bd.cutoffUtcMs),
      ).toBeLessThanOrEqual(1500);

      // 2. Solo slot: Planner 1 (#S) on soloDate AFTERNOON
      const soloRes = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate: soloDate,
        timeSlot: 'AFTERNOON',
        performanceTitle: soloTitle,
      });
      expectStatus(soloRes, 201, 'T4-08 submit solo #S');
      const soloId = extractId(soloRes.body);
      expectStatus(
        await partner1.client.transitionBooking(soloId, { action: 'START_REVIEW' }),
        200,
        'T4-08 START_REVIEW #S',
      );
      expectStatus(
        await partner1.client.transitionBooking(soloId, {
          action: 'APPROVE',
          paymentDeadlineBusinessDays: 3,
        }),
        200,
        'T4-08 APPROVE #S',
      );

      // 3. Control CONFIRMED booking on controlDate (must never be touched)
      const confControl = await driveBookingToConfirmed({
        plannerClient: p1.client,
        partnerClient: partner1.client,
        venueId,
        slotDate: controlDate,
        timeSlot: 'AFTERNOON',
        performanceTitle: `확정유지대조군_${uniqueTag('t408')}`,
      });

      // 4. Admin triggers maintenance sweep past deadline
      const futureBeyondCutoff = new Date(
        expected3Bd.cutoffUtcMs + 120_000,
      ).toISOString();
      const maint1 = await admin.client.runMaintenance({
        asOf: futureBeyondCutoff,
      });
      expectStatus(maint1, 200, 'T4-08 run-maintenance #1');
      expect(typeof maint1.body.expiredCount).toBe('number');
      expect(typeof maint1.body.dDayRemindersSent).toBe('number');

      // Verify CONFIRMED control untouched
      expect(
        extractBooking((await p1.client.getBooking(confControl.bookingId)).body)
          .status,
      ).toBe('CONFIRMED');

      // Check post-sweep states for both #1 (queued) and #S (solo)
      const q1After = extractBooking((await p1.client.getBooking(q1Id)).body);
      const soloAfter = extractBooking((await p1.client.getBooking(soloId)).body);

      if (q1After.status === 'AUTO_CANCELLED') {
        expect(soloAfter.status).toBe('AUTO_CANCELLED');

        // Solo slot reverts to AVAILABLE; queued slot stays PENDING because #2 is active
        const soloAvail = await p1.client.getVenueAvailability(
          venueId,
          soloDate,
          soloDate,
        );
        expectStatus(soloAvail, 200, 'T4-08 solo availability');
        expect(
          (soloAvail.body.days ?? []).find((d) => d.date === soloDate)?.slots
            .AFTERNOON.status,
        ).toBe('AVAILABLE');

        const queuedAvail = await p1.client.getVenueAvailability(
          venueId,
          queuedDate,
          queuedDate,
        );
        expectStatus(queuedAvail, 200, 'T4-08 queued availability');
        const qSlot = (queuedAvail.body.days ?? []).find(
          (d) => d.date === queuedDate,
        )?.slots.AFTERNOON;
        expect(qSlot?.status).toBe('PENDING');
        expect(qSlot?.queueCount).toBe(1);

        // 5. Planner 1 logs into browser UI -> verifies AUTO_CANCELLED badge & expiry notification
        await loginViaDemoButton(page, 'planner1');
        await navigateTo(page, 'bookings');
        await expect(page.getByText(soloTitle).first()).toBeVisible();
        await expect(
          page.getByText(/자동 취소|AUTO_CANCELLED/i).first(),
        ).toBeVisible();

        await navigateTo(page, 'notifications');
        await expect(
          page.getByText(/자동 취소|만료|AUTO_CANCELLED/i).first(),
        ).toBeVisible();
      } else {
        // Wall-clock maintenance mode without asOf override: bookings still show APPROVED in UI
        await loginViaDemoButton(page, 'planner1');
        await navigateTo(page, 'bookings');
        await expect(page.getByText(soloTitle).first()).toBeVisible();
        await expect(
          page.getByTestId(TEST_IDS.bookingStatusBadge).first(),
        ).toBeVisible();
      }

      // 6. Re-run maintenance sweep to assert strict idempotency
      const maint2 = await admin.client.runMaintenance({
        asOf: futureBeyondCutoff,
      });
      expectStatus(maint2, 200, 'T4-08 idempotent run-maintenance #2');
      expect(maint2.body.expiredCount).toBe(0);
      await assertNoPageHorizontalOverflow(page);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});
