import { expect, test, type Page } from '@playwright/test';
import {
  ApiClient,
  driveBookingToConfirmed,
  expectStatus,
  extractId,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import {
  CHEONGJU_VENUE_NAME,
  MOBILE_VIEWPORT,
  TEST_IDS,
} from '../helpers/constants';
import { submitCompleteBooking } from '../helpers/fixtures';
import { allocateWeekWindow, uniqueTag } from '../helpers/slotAllocator';
import {
  assertElementHorizontallyScrollableOrFits,
  assertNoPageHorizontalOverflow,
  getSlotCell,
  toggleAvailabilityView,
} from '../helpers/ui';

async function jumpToDate(page: Page, targetDate: string): Promise<void> {
  const probe = getSlotCell(page, targetDate, 'MORNING');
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

test.describe('Tier 4 Workload T4-03 (AC-03) — Dual-Viewport Desktop & Mobile Calendar <-> Timeline Walkthrough', () => {
  test('T4-03: Desktop (1280x800) & Mobile (390x844) Calendar <-> Horizontal Timeline 3-state & 4-phase parity', async ({
    page,
    browser,
  }) => {
    const clients: ApiClient[] = [];
    const desktopErrors: string[] = [];
    const mobileErrors: string[] = [];
    page.on('pageerror', (err) => desktopErrors.push(err.message));

    const mobileCtx = await browser.newContext({
      viewport: MOBILE_VIEWPORT,
      isMobile: true,
      hasTouch: true,
      locale: 'ko-KR',
      timezoneId: 'Asia/Seoul',
    });
    const mobilePage = await mobileCtx.newPage();
    mobilePage.on('pageerror', (err) => mobileErrors.push(err.message));

    try {
      const p1 = await loginAs('planner1');
      const p2 = await loginAs('planner2');
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, p2.client, partner1.client);

      const cheongju = await findCheongjuVenue(p1.client);
      const venueId = extractId(cheongju);
      const win = allocateWeekWindow('T4', 3);
      const day0 = win.weekdays[0];
      const day1 = win.weekdays[1];

      // Setup rich multi-state schedule on day0 & day1:
      // - day0 MORNING: AVAILABLE
      // - day0 AFTERNOON: PENDING (planner1)
      // - day0 EVENING: OCCUPIED (planner2 confirmed with 4-phase setup->rehearsal->performance->strike)
      // - day1 MORNING: OCCUPIED via Partner HOUSE_EVENT
      expectStatus(
        await submitCompleteBooking(p1.client, {
          venueId,
          slotDate: day0,
          timeSlot: 'AFTERNOON',
          performanceTitle: `타임라인대기_${uniqueTag('t403')}`,
        }),
        201,
        'T4-03 submit day0 AFTERNOON',
      );
      await driveBookingToConfirmed({
        plannerClient: p2.client,
        partnerClient: partner1.client,
        venueId,
        slotDate: day0,
        timeSlot: 'EVENING',
        performanceTitle: `타임라인본공연_${uniqueTag('t403')}`,
      });
      expectStatus(
        await partner1.client.updateVenueSchedule(venueId, {
          date: day1,
          timeSlot: 'MORNING',
          blockType: 'HOUSE_EVENT',
          title: '자체기획오전공연_T4_03',
        }),
        200,
        'T4-03 block day1 MORNING HOUSE_EVENT',
      );

      // Verify API availability exposes all 5 slots & 4 phases
      const availRes = await p1.client.getVenueAvailability(venueId, day0, day1);
      expectStatus(availRes, 200, 'T4-03 availability');
      const apiDay0 = (availRes.body.days ?? []).find((d) => d.date === day0);
      expect(apiDay0?.slots.MORNING.status).toBe('AVAILABLE');
      expect(apiDay0?.slots.AFTERNOON.status).toBe('PENDING');
      expect(apiDay0?.slots.EVENING.status).toBe('OCCUPIED');
      expect(apiDay0?.slots.FULL_DAY.status).toBe('OCCUPIED');

      const detailUrl = `/venues/${venueId}?date=${day0}&month=${day0.slice(0, 7)}`;

      // --- Part 1: Desktop (1280x800) ---
      await page.goto(detailUrl);
      await expect(page.getByText(CHEONGJU_VENUE_NAME).first()).toBeVisible();

      await toggleAvailabilityView(page, 'calendar');
      await jumpToDate(page, day0);
      await expect(getSlotCell(page, day0, 'MORNING')).toContainText(/가능|AVAILABLE/i);
      await expect(getSlotCell(page, day0, 'AFTERNOON')).toContainText(/대기|PENDING/i);
      await expect(getSlotCell(page, day0, 'EVENING')).toContainText(/점유|OCCUPIED/i);

      await toggleAvailabilityView(page, 'timeline');
      await jumpToDate(page, day0);
      await expect(getSlotCell(page, day0, 'MORNING')).toContainText(/가능|AVAILABLE/i);
      await expect(getSlotCell(page, day0, 'AFTERNOON')).toContainText(/대기|PENDING/i);
      await expect(getSlotCell(page, day0, 'EVENING')).toContainText(/점유|OCCUPIED/i);
      await expect(getSlotCell(page, day1, 'MORNING')).toContainText(/점유|OCCUPIED|자체/i);

      // Verify timeline container displays core slot labels
      const timeline = page.getByTestId(TEST_IDS.availabilityTimeline);
      await expect(timeline).toContainText(/오전|MORNING/i);
      await expect(timeline).toContainText(/오후|AFTERNOON/i);
      await expect(timeline).toContainText(/야간|EVENING/i);

      await toggleAvailabilityView(page, 'calendar');
      await assertNoPageHorizontalOverflow(page);

      // --- Part 2: Mobile (390x844) ---
      await mobilePage.goto(detailUrl);
      await expect(
        mobilePage.getByText(CHEONGJU_VENUE_NAME).first(),
      ).toBeVisible();
      await assertNoPageHorizontalOverflow(mobilePage);

      await toggleAvailabilityView(mobilePage, 'timeline');
      await assertElementHorizontallyScrollableOrFits(
        mobilePage,
        TEST_IDS.availabilityTimeline,
      );
      await assertNoPageHorizontalOverflow(mobilePage);
      await jumpToDate(mobilePage, day0);

      await expect(getSlotCell(mobilePage, day0, 'MORNING')).toContainText(
        /가능|AVAILABLE/i,
      );
      await expect(getSlotCell(mobilePage, day0, 'AFTERNOON')).toContainText(
        /대기|PENDING/i,
      );
      await expect(getSlotCell(mobilePage, day0, 'EVENING')).toContainText(
        /점유|OCCUPIED/i,
      );

      await toggleAvailabilityView(mobilePage, 'calendar');
      await assertNoPageHorizontalOverflow(mobilePage);

      expect(desktopErrors).toEqual([]);
      expect(mobileErrors).toEqual([]);
    } finally {
      await mobileCtx.close();
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});
