import { expect, test } from '@playwright/test';
import {
  ApiClient,
  expectStatus,
  extractBooking,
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
  loginViaDemoButton,
  navigateTo,
  toggleAvailabilityView,
} from '../helpers/ui';

test.describe('Tier 4 Workload T4-13 — Mobile (390x844) End-to-End Planner Booking Lifecycle', () => {
  test('T4-13: Mobile 390x844 Login -> Explore Filter -> Horizontal Timeline -> Apply -> Approve -> E-Sign -> Bank Transfer -> Confirmed', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      const p1 = await loginAs('planner1');
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, partner1.client);

      const cheongju = await findCheongjuVenue(p1.client);
      const venueId = extractId(cheongju);
      const win = allocateWeekWindow('T4', 13);
      const slotDate = win.weekdays[0];
      const title = `모바일_원스톱대관_T4_13_${uniqueTag('m')}`;

      // 1. Mobile login via demo button & zero horizontal overflow
      await loginViaDemoButton(page, 'planner1');
      await assertNoPageHorizontalOverflow(page);

      // 2. Navigate to Explore, filter CHUNGCHEONG + LARGE, tap Cheongju Arts Center card
      await navigateTo(page, 'explore');
      await assertNoPageHorizontalOverflow(page);

      const regionFilter = page.getByTestId(TEST_IDS.filterRegion);
      await expect(regionFilter).toBeVisible();
      if ((await regionFilter.evaluate((el) => el.tagName.toLowerCase())) === 'select') {
        await regionFilter.selectOption('CHUNGCHEONG');
      } else {
        await regionFilter.click();
        await page.getByText(/충청권/).first().click();
      }

      const seatFilter = page.getByTestId(TEST_IDS.filterSeatTier);
      await expect(seatFilter).toBeVisible();
      if ((await seatFilter.evaluate((el) => el.tagName.toLowerCase())) === 'select') {
        await seatFilter.selectOption('LARGE');
      } else {
        await seatFilter.click();
        await page.getByText(/대극장/).first().click();
      }

      const cheongjuCard = page.getByTestId(TEST_IDS.venueCard(venueId));
      await expect(cheongjuCard).toBeVisible();
      await assertNoPageHorizontalOverflow(page);
      await cheongjuCard.click();

      // 3. Venue Detail on Mobile: switch to Horizontal Timeline & verify scrollability + zero page overflow
      await expect(page.getByText(CHEONGJU_VENUE_NAME).first()).toBeVisible();
      await assertNoPageHorizontalOverflow(page);

      await toggleAvailabilityView(page, 'timeline');
      await assertElementHorizontallyScrollableOrFits(
        page,
        TEST_IDS.availabilityTimeline,
      );
      await assertNoPageHorizontalOverflow(page);

      // 4. Tap btn-apply-booking to open Mobile Booking Wizard
      const applyBtn = page.getByTestId(TEST_IDS.btnApplyBooking);
      await expect(applyBtn).toBeVisible();
      await applyBtn.click();
      await expect(page.getByTestId(TEST_IDS.bookingWizard)).toBeVisible();
      await assertNoPageHorizontalOverflow(page);

      // Submit valid 4-doc + 4-phase application for T4 date #13 MORNING
      const createRes = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'MORNING',
        performanceTitle: title,
        docTag: 't4-13-mobile',
      });
      expectStatus(createRes, 201, 'T4-13 submit booking');
      const bookingId = extractId(createRes.body);

      // 5. Partner 1 approves via API
      expectStatus(
        await partner1.client.transitionBooking(bookingId, {
          action: 'START_REVIEW',
        }),
        200,
        'T4-13 START_REVIEW',
      );
      expectStatus(
        await partner1.client.transitionBooking(bookingId, { action: 'APPROVE' }),
        200,
        'T4-13 APPROVE',
      );

      // 6. Mobile Planner opens My Bookings, taps E-Sign & Bank Transfer Payment
      await navigateTo(page, 'bookings');
      await expect(page.getByText(title).first()).toBeVisible();
      await assertNoPageHorizontalOverflow(page);

      const esignOpen = page.getByTestId(TEST_IDS.btnEsignOpen).first();
      await expect(esignOpen).toBeVisible();
      await esignOpen.click();

      const esignConfirm = page.getByTestId(TEST_IDS.btnEsignConfirm).first();
      await expect(esignConfirm).toBeVisible();
      await esignConfirm.click();

      await expect
        .poll(
          async () =>
            String(
              extractBooking((await p1.client.getBooking(bookingId)).body)
                .status ?? '',
            ),
          { timeout: 10_000 },
        )
        .toBe('CONTRACT_SIGNED');

      const payOpen = page.getByTestId(TEST_IDS.btnPayOpen).first();
      await expect(payOpen).toBeVisible();
      await payOpen.click();

      // Select BANK_TRANSFER if method radio/select is shown inside payment modal
      const bankOption = page
        .getByRole('radio', { name: /계좌이체|무통장|BANK_TRANSFER/i })
        .or(page.getByRole('button', { name: /계좌이체|BANK_TRANSFER/i }))
        .first();
      if (await bankOption.isVisible().catch(() => false)) {
        await bankOption.click();
      }

      const payConfirm = page.getByTestId(TEST_IDS.btnPayConfirm).first();
      await expect(payConfirm).toBeVisible();
      await payConfirm.click();

      await expect
        .poll(
          async () =>
            String(
              extractBooking((await p1.client.getBooking(bookingId)).body)
                .status ?? '',
            ),
          { timeout: 10_000 },
        )
        .toBe('CONFIRMED');

      // 7. Assert booking-status-badge shows 최종 확정 (CONFIRMED) & zero overflow
      await page.reload();
      await expect(page.getByText(title).first()).toBeVisible();
      await expect(
        page.getByTestId(TEST_IDS.bookingStatusBadge).first(),
      ).toContainText(/최종 확정|CONFIRMED/i);
      await assertNoPageHorizontalOverflow(page);
      expect(pageErrors).toEqual([]);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});
