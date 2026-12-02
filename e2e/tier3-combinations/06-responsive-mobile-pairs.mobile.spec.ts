import { expect, test, type Page } from '@playwright/test';
import {
  ApiClient,
  driveBookingToConfirmed,
  expectStatus,
  extractId,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import { CHEONGJU_VENUE_NAME, TEST_IDS } from '../helpers/constants';
import { submitCompleteBooking } from '../helpers/fixtures';
import { allocateWeekWindow, uniqueTag } from '../helpers/slotAllocator';
import {
  assertElementHorizontallyScrollableOrFits,
  assertNoPageHorizontalOverflow,
  getSlotCell,
  toggleAvailabilityView,
} from '../helpers/ui';

async function ensureMobileDateVisible(
  page: Page,
  targetDate: string,
): Promise<void> {
  const probe = getSlotCell(page, targetDate, 'AFTERNOON');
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
  for (let i = 0; i < 36; i += 1) {
    if (await probe.isVisible().catch(() => false)) {
      return;
    }
    if (!(await nextBtn.isVisible().catch(() => false))) {
      break;
    }
    await nextBtn.click();
  }
}

test.describe('Tier 3 — Mobile (390x844) Responsive Cross-Feature UI Pairs', () => {
  test('T3-24: Mobile (390x844) Calendar <-> Horizontal Timeline toggle, scrollability & zero page overflow', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      const p1 = await loginAs('planner1');
      const p2 = await loginAs('planner2');
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, p2.client, partner1.client);

      const cheongju = await findCheongjuVenue(p1.client);
      const venueId = extractId(cheongju);
      const win = allocateWeekWindow('T3', 24);
      const slotDate = win.weekdays[0];

      // AFTERNOON = PENDING, EVENING = OCCUPIED, MORNING = AVAILABLE
      expectStatus(
        await submitCompleteBooking(p1.client, {
          venueId,
          slotDate,
          timeSlot: 'AFTERNOON',
          performanceTitle: `모바일대기_${uniqueTag('t324')}`,
        }),
        201,
        'T3-24 submit AFTERNOON pending',
      );
      await driveBookingToConfirmed({
        plannerClient: p2.client,
        partnerClient: partner1.client,
        venueId,
        slotDate,
        timeSlot: 'EVENING',
        performanceTitle: `모바일확정_${uniqueTag('t324')}`,
      });

      await page.goto(
        `/venues/${venueId}?date=${slotDate}&month=${slotDate.slice(0, 7)}`,
      );
      await expect(page.getByText(CHEONGJU_VENUE_NAME).first()).toBeVisible();

      // Calendar mode: zero page horizontal overflow on 390x844
      await toggleAvailabilityView(page, 'calendar');
      await assertNoPageHorizontalOverflow(page);
      await ensureMobileDateVisible(page, slotDate);

      await expect(getSlotCell(page, slotDate, 'AFTERNOON')).toContainText(
        /대기|PENDING/i,
      );
      await expect(getSlotCell(page, slotDate, 'EVENING')).toContainText(
        /점유|OCCUPIED/i,
      );

      // Horizontal Timeline mode: horizontally scrollable container & zero page overflow
      await toggleAvailabilityView(page, 'timeline');
      await assertElementHorizontallyScrollableOrFits(
        page,
        TEST_IDS.availabilityTimeline,
      );
      await assertNoPageHorizontalOverflow(page);
      await ensureMobileDateVisible(page, slotDate);

      await expect(getSlotCell(page, slotDate, 'AFTERNOON')).toContainText(
        /대기|PENDING/i,
      );
      await expect(getSlotCell(page, slotDate, 'EVENING')).toContainText(
        /점유|OCCUPIED/i,
      );

      // Toggle back to Calendar cleanly
      await toggleAvailabilityView(page, 'calendar');
      await assertNoPageHorizontalOverflow(page);
      expect(pageErrors).toEqual([]);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-26: Mobile (390x844) Explore multi-condition search (region + seatTier) -> Venue Detail navigation & specs', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      clients.push(p1.client);

      const cheongju = await findCheongjuVenue(p1.client);
      const cheongjuId = extractId(cheongju);

      await page.goto('/explore');
      await assertNoPageHorizontalOverflow(page);

      // Apply multi-condition filter: region=CHUNGCHEONG + seatTier=LARGE
      const regionFilter = page.getByTestId(TEST_IDS.filterRegion);
      await expect(regionFilter).toBeVisible();
      const regTag = await regionFilter.evaluate((el) =>
        el.tagName.toLowerCase(),
      );
      if (regTag === 'select') {
        await regionFilter.selectOption('CHUNGCHEONG');
      } else {
        await regionFilter.click();
        await page.getByRole('option', { name: /충청/i }).or(page.getByText(/충청권/)).first().click();
      }

      const seatFilter = page.getByTestId(TEST_IDS.filterSeatTier);
      await expect(seatFilter).toBeVisible();
      const seatTag = await seatFilter.evaluate((el) =>
        el.tagName.toLowerCase(),
      );
      if (seatTag === 'select') {
        await seatFilter.selectOption('LARGE');
      } else {
        await seatFilter.click();
        await page
          .getByRole('button', { name: /대극장|LARGE/i })
          .or(page.getByText(/대극장/))
          .first()
          .click();
      }

      const card = page.getByTestId(TEST_IDS.venueCard(cheongjuId));
      await expect(card).toBeVisible();
      await expect(card).toContainText(CHEONGJU_VENUE_NAME);
      await assertNoPageHorizontalOverflow(page);

      // Tap card -> Venue Detail renders full Appendix 1 specs cleanly on 390x844
      await card.click();
      await expect(page.getByText(CHEONGJU_VENUE_NAME).first()).toBeVisible();
      await expect(page.getByText(/1,493|1493/).first()).toBeVisible();
      await expect(page.getByText(/18/).first()).toBeVisible();
      await expect(page.getByText(/16/).first()).toBeVisible();
      await expect(page.getByText(/22/).first()).toBeVisible();
      await assertNoPageHorizontalOverflow(page);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});
