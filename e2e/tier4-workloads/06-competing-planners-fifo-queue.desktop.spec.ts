import { expect, test, type Page } from '@playwright/test';
import {
  ApiClient,
  assertErrorEnvelope,
  expectStatus,
  extractBooking,
  extractId,
  extractQueueNumber,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import { TEST_IDS } from '../helpers/constants';
import { submitCompleteBooking } from '../helpers/fixtures';
import { allocateWeekWindow, uniqueTag } from '../helpers/slotAllocator';
import {
  assertNoPageHorizontalOverflow,
  getSlotCell,
  loginViaDemoButton,
  navigateTo,
} from '../helpers/ui';

async function ensureDateVisible(page: Page, targetDate: string): Promise<void> {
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

test.describe('Tier 4 Workload T4-06 (AC-06) — Competing Planners FIFO Queue & Queue-Aware Release', () => {
  test('T4-06: Partner UI FIFO queue order (#1 before #2), mandatory rejection reason guard & queue-aware release', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const p2 = await loginAs('planner2');
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, p2.client, partner1.client);

      const cheongju = await findCheongjuVenue(p1.client);
      const venueId = extractId(cheongju);
      const win = allocateWeekWindow('T4', 6);
      const slotDate = win.weekdays[0];
      const title1 = `선착순1순위_${uniqueTag('t406')}`;
      const title2 = `선착순2순위_${uniqueTag('t406')}`;

      // 1. Planner 1 & Planner 2 apply on the exact same slot -> queueNumber 1 & 2
      const b1Res = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
        performanceTitle: title1,
      });
      const b2Res = await submitCompleteBooking(p2.client, {
        venueId,
        slotDate,
        timeSlot: 'EVENING',
        performanceTitle: title2,
      });
      expectStatus(b1Res, 201, 'T4-06 submit #1');
      expectStatus(b2Res, 201, 'T4-06 submit #2');
      const b1Id = extractId(b1Res.body);
      const b2Id = extractId(b2Res.body);
      expect(extractQueueNumber(b1Res.body)).toBe(1);
      expect(extractQueueNumber(b2Res.body)).toBe(2);

      // 2. Partner 1 logs in via UI -> partner-review-queue displays #1 strictly before #2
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
      await expect(reviewQueue).toContainText(title1);
      await expect(reviewQueue).toContainText(title2);
      await expect(
        reviewQueue.getByTestId(TEST_IDS.bookingQueueBadge).first(),
      ).toBeVisible();

      const queueText = await reviewQueue.innerText();
      expect(
        queueText.indexOf(title1),
        'Partner review queue must display #1 before #2 in FIFO order',
      ).toBeLessThan(queueText.indexOf(title2));

      // 3. EC-20: Empty rejection reason MUST fail 422
      expectStatus(
        await partner1.client.transitionBooking(b1Id, { action: 'START_REVIEW' }),
        200,
        'T4-06 START_REVIEW #1',
      );
      const emptyReasonRes = await partner1.client.transitionBooking(b1Id, {
        action: 'REJECT',
        reason: '',
      });
      assertErrorEnvelope(
        emptyReasonRes,
        [400, 422],
        'T4-06 empty rejection reason rejected',
      );

      // 4. Reject #1 with mandatory reason -> slot MUST REMAIN PENDING because #2 is active
      expectStatus(
        await partner1.client.transitionBooking(b1Id, {
          action: 'REJECT',
          reason: '1순위 공연 기획서 안전요건 미달',
        }),
        200,
        'T4-06 REJECT #1',
      );
      expect(
        extractBooking((await p1.client.getBooking(b1Id)).body).status,
      ).toBe('REJECTED');

      const availMid = await p1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availMid, 200, 'T4-06 availability mid');
      const midSlot = (availMid.body.days ?? []).find(
        (d) => d.date === slotDate,
      )?.slots.EVENING;
      expect(midSlot?.status).toBe('PENDING');
      expect(midSlot?.queueCount).toBe(1);

      // Verify Venue Detail UI reflects 대기 (PENDING) while #2 remains queued
      await page.goto(
        `/venues/${venueId}?date=${slotDate}&month=${slotDate.slice(0, 7)}`,
      );
      await ensureDateVisible(page, slotDate);
      await expect(getSlotCell(page, slotDate, 'EVENING')).toContainText(
        /대기|PENDING/i,
      );

      // 5. Reject #2 with mandatory reason -> 0 active apps left -> slot reverts to AVAILABLE (가능)
      expectStatus(
        await partner1.client.transitionBooking(b2Id, { action: 'START_REVIEW' }),
        200,
        'T4-06 START_REVIEW #2',
      );
      expectStatus(
        await partner1.client.transitionBooking(b2Id, {
          action: 'REJECT',
          reason: '2순위 일정 조정 불가',
        }),
        200,
        'T4-06 REJECT #2',
      );
      expect(
        extractBooking((await p2.client.getBooking(b2Id)).body).status,
      ).toBe('REJECTED');

      const availFinal = await p1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(availFinal, 200, 'T4-06 availability final');
      const finalSlot = (availFinal.body.days ?? []).find(
        (d) => d.date === slotDate,
      )?.slots.EVENING;
      expect(finalSlot?.status).toBe('AVAILABLE');
      expect(finalSlot?.queueCount).toBe(0);

      await page.reload();
      await ensureDateVisible(page, slotDate);
      await expect(getSlotCell(page, slotDate, 'EVENING')).toContainText(
        /가능|AVAILABLE/i,
      );
      await assertNoPageHorizontalOverflow(page);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});
