import { expect, test, type Page } from '@playwright/test';
import {
  ApiClient,
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  extractQueueNumber,
  findCheongjuVenue,
  loginAs,
  registerFreshUser,
} from '../helpers/api';
import {
  AUTO_REJECT_COMPETING_REASON,
  TEST_IDS,
} from '../helpers/constants';
import { submitCompleteBooking } from '../helpers/fixtures';
import { allocateWeekWindow, uniqueTag } from '../helpers/slotAllocator';
import {
  assertNoPageHorizontalOverflow,
  getSlotCell,
  loginViaDemoButton,
  logoutViaUi,
  navigateTo,
} from '../helpers/ui';

async function ensureEveningSlotVisible(
  page: Page,
  targetDate: string,
): Promise<void> {
  const probe = getSlotCell(page, targetDate, 'EVENING');
  if (await probe.isVisible().catch(() => false)) {
    return;
  }
  const dateInput = page.locator('input[type="date"]').first();
  if (await dateInput.isVisible().catch(() => false)) {
    await dateInput.fill(targetDate);
    await dateInput.dispatchEvent('change');
    if (await probe.isVisible().catch(() => false)) {
      return;
    }
  }
  const monthInput = page.locator('input[type="month"]').first();
  if (await monthInput.isVisible().catch(() => false)) {
    await monthInput.fill(targetDate.slice(0, 7));
    await monthInput.dispatchEvent('change');
    if (await probe.isVisible().catch(() => false)) {
      return;
    }
  }
  const nextBtn = page
    .getByRole('button', { name: /다음|next|›|»|>/i })
    .first();
  for (let i = 0; i < 42; i += 1) {
    if (await probe.isVisible().catch(() => false)) {
      return;
    }
    if (!(await nextBtn.isVisible().catch(() => false))) {
      break;
    }
    await nextBtn.click();
  }
}

test.describe('Tier 4 Workload T4-14 — Peak Open-Season 12-Planner Burst + Partner UI Queue Triage', () => {
  test('T4-14: 12 concurrent planners burst -> Partner UI FIFO queue -> #1 confirms -> #2..#12 auto-rejected -> UI 점유', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      const partner1 = await loginAs('partner1');
      clients.push(partner1.client);

      const cheongju = await findCheongjuVenue(partner1.client);
      const venueId = extractId(cheongju);
      const win = allocateWeekWindow('T4', 14);
      const slotDate = win.weekdays[0];
      const runTag = uniqueTag('t414');

      // 1. Register 12 fresh planners in parallel
      const planners = await Promise.all(
        Array.from({ length: 12 }, (_, idx) =>
          registerFreshUser({
            role: 'PLANNER',
            prefix: `t4_14_p${idx + 1}`,
          }),
        ),
      );
      for (const p of planners) {
        clients.push(p.client);
      }

      // 2. Fire 12 simultaneous booking requests on the exact same slot via Promise.all
      const burstResults = await Promise.all(
        planners.map((p, idx) =>
          submitCompleteBooking(p.client, {
            venueId,
            slotDate,
            timeSlot: 'EVENING',
            performanceTitle: `성수기티켓오픈_${idx + 1}_${runTag}`,
          }),
        ),
      );

      // 3. Assert all 12 return 201, zero 500s, and queueNumbers form exact {1..12}
      const entries: Array<{
        bookingId: string;
        queueNumber: number;
        title: string;
        client: ApiClient;
      }> = [];

      for (let i = 0; i < burstResults.length; i += 1) {
        const res = burstResults[i];
        expectStatus(res, 201, `T4-14 burst #${i + 1}`);
        entries.push({
          bookingId: extractId(res.body),
          queueNumber: extractQueueNumber(res.body),
          title: `성수기티켓오픈_${i + 1}_${runTag}`,
          client: planners[i].client,
        });
      }

      const sortedByQueue = [...entries].sort(
        (a, b) => a.queueNumber - b.queueNumber,
      );
      expect(sortedByQueue.map((e) => e.queueNumber)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
      ]);

      const winner = sortedByQueue[0];
      const losers = sortedByQueue.slice(1);

      // 4. Partner 1 logs into UI -> partner-review-queue renders #1..#12 cleanly in FIFO order
      await loginViaDemoButton(page, 'partner1');
      await navigateTo(page, 'partner');

      const reviewQueue = page.getByTestId(TEST_IDS.partnerReviewQueue);
      if (!(await reviewQueue.isVisible().catch(() => false))) {
        const reviewTab = page
          .getByRole('tab', { name: /심사|신청|대관/i })
          .or(page.getByRole('button', { name: /심사|신청|대관/i }))
          .first();
        if (await reviewTab.isVisible().catch(() => false)) {
          await reviewTab.click();
        }
      }
      await expect(reviewQueue).toBeVisible();
      await expect(reviewQueue).toContainText(winner.title);
      await expect(reviewQueue).toContainText(losers[losers.length - 1].title);

      const queueText = await reviewQueue.innerText();
      expect(
        queueText.indexOf(winner.title),
        'Partner review queue must list #1 ahead of #12',
      ).toBeLessThan(queueText.indexOf(losers[losers.length - 1].title));
      await assertNoPageHorizontalOverflow(page);

      // 5. Partner 1 approves #1 -> #1 signs e-contract & completes CARD payment -> CONFIRMED
      expectStatus(
        await partner1.client.transitionBooking(winner.bookingId, {
          action: 'START_REVIEW',
        }),
        200,
        'T4-14 START_REVIEW #1',
      );
      expectStatus(
        await partner1.client.transitionBooking(winner.bookingId, {
          action: 'APPROVE',
        }),
        200,
        'T4-14 APPROVE #1',
      );
      expectStatus(
        await winner.client.signContract(winner.bookingId),
        [200, 201],
        'T4-14 sign #1',
      );
      expectStatus(
        await winner.client.payBooking(winner.bookingId, {
          method: 'CARD',
          paymentType: 'FULL',
          idempotencyKey: uniqueTag('t414_win'),
        }),
        [200, 201],
        'T4-14 pay #1',
      );

      expect(
        extractBooking((await winner.client.getBooking(winner.bookingId)).body)
          .status,
      ).toBe('CONFIRMED');

      // 6. Assert ALL 11 losing competitors (#2..#12) auto-rejected with exact reason & notified
      for (const loser of losers) {
        const res = await loser.client.getBooking(loser.bookingId);
        expectStatus(res, 200, `T4-14 get loser #${loser.queueNumber}`);
        const booking = extractBooking(res.body);
        expect(
          booking.status,
          `Loser #${loser.queueNumber} must be auto-REJECTED`,
        ).toBe('REJECTED');
        expect(JSON.stringify(booking)).toContain(AUTO_REJECT_COMPETING_REASON);

        const notifRes = await loser.client.listNotifications();
        expectStatus(notifRes, 200, `T4-14 notifications loser #${loser.queueNumber}`);
        const notifs = extractList<Record<string, unknown>>(
          notifRes.body,
          'notifications',
          'items',
        );
        expect(
          notifs.some((n) => {
            const s = JSON.stringify(n);
            return (
              s.includes('반려') ||
              s.includes('REJECTED') ||
              s.includes(AUTO_REJECT_COMPETING_REASON)
            );
          }),
          `Loser #${loser.queueNumber} must receive auto-rejection notification`,
        ).toBe(true);
      }

      // 7. Open Venue Detail in browser as Planner 1 -> slot-cell displays 점유 (OCCUPIED)
      await logoutViaUi(page);
      await loginViaDemoButton(page, 'planner1');
      await page.goto(
        `/venues/${venueId}?date=${slotDate}&month=${slotDate.slice(0, 7)}`,
      );
      await ensureEveningSlotVisible(page, slotDate);
      await expect(getSlotCell(page, slotDate, 'EVENING')).toContainText(
        /점유|OCCUPIED/i,
      );
      await assertNoPageHorizontalOverflow(page);
      expect(pageErrors).toEqual([]);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});
