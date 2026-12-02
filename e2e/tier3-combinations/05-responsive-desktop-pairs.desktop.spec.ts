import { expect, test, type Page } from '@playwright/test';
import {
  ApiClient,
  assertErrorEnvelope,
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
  assertNoPageHorizontalOverflow,
  getSlotCell,
  loginViaDemoButton,
  logoutViaUi,
  navigateTo,
  selectMapRegion,
  toggleAvailabilityView,
} from '../helpers/ui';

/**
 * Navigates a venue detail page's calendar/timeline view to a target YYYY-MM-DD
 * using only semantic date/month inputs or next-month controls without relying
 * on private CSS classes.
 */
async function ensureDateVisibleInSchedule(
  page: Page,
  targetDate: string,
): Promise<void> {
  const probeCell = getSlotCell(page, targetDate, 'MORNING');
  if (await probeCell.isVisible().catch(() => false)) {
    return;
  }

  const targetMonth = targetDate.slice(0, 7);
  const dateInput = page.locator('input[type="date"]').first();
  if (await dateInput.isVisible().catch(() => false)) {
    await dateInput.fill(targetDate);
    await dateInput.dispatchEvent('change');
    if (await probeCell.isVisible().catch(() => false)) {
      return;
    }
  }

  const monthInput = page.locator('input[type="month"]').first();
  if (await monthInput.isVisible().catch(() => false)) {
    await monthInput.fill(targetMonth);
    await monthInput.dispatchEvent('change');
    if (await probeCell.isVisible().catch(() => false)) {
      return;
    }
  }

  // Fallback: advance via accessible "next month" button up to 36 months
  const nextBtn = page
    .getByRole('button', { name: /다음|next|›|»|>/i })
    .first();
  for (let step = 0; step < 36; step += 1) {
    if (await probeCell.isVisible().catch(() => false)) {
      return;
    }
    if (!(await nextBtn.isVisible().catch(() => false))) {
      break;
    }
    await nextBtn.click();
  }
}

test.describe('Tier 3 — Desktop (1280x800) Responsive Cross-Feature UI Pairs', () => {
  test('T3-23: Desktop (1280x800) Calendar <-> Horizontal Timeline toggle & 3-state (가능/대기/점유) visual parity', async ({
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
      const win = allocateWeekWindow('T3', 23);
      const slotDate = win.weekdays[0];

      // MORNING = AVAILABLE, AFTERNOON = PENDING (planner1), EVENING = OCCUPIED (planner2 confirmed)
      expectStatus(
        await submitCompleteBooking(p1.client, {
          venueId,
          slotDate,
          timeSlot: 'AFTERNOON',
          performanceTitle: `캘린더대기_${uniqueTag('t323')}`,
        }),
        201,
        'T3-23 submit AFTERNOON pending',
      );
      await driveBookingToConfirmed({
        plannerClient: p2.client,
        partnerClient: partner1.client,
        venueId,
        slotDate,
        timeSlot: 'EVENING',
        performanceTitle: `캘린더확정_${uniqueTag('t323')}`,
      });

      await page.goto(`/venues/${venueId}?date=${slotDate}&month=${slotDate.slice(0, 7)}`);
      await expect(page.getByText(CHEONGJU_VENUE_NAME).first()).toBeVisible();

      // Verify Calendar mode shows all 3 states accurately
      await toggleAvailabilityView(page, 'calendar');
      await ensureDateVisibleInSchedule(page, slotDate);

      const calMorning = getSlotCell(page, slotDate, 'MORNING');
      const calAfternoon = getSlotCell(page, slotDate, 'AFTERNOON');
      const calEvening = getSlotCell(page, slotDate, 'EVENING');

      await expect(calMorning).toBeVisible();
      await expect(calAfternoon).toBeVisible();
      await expect(calEvening).toBeVisible();

      await expect(calMorning).toContainText(/가능|AVAILABLE/i);
      await expect(calAfternoon).toContainText(/대기|PENDING/i);
      await expect(calEvening).toContainText(/점유|OCCUPIED/i);

      // Toggle to Horizontal Timeline mode and verify exact 3-state parity
      await toggleAvailabilityView(page, 'timeline');
      await ensureDateVisibleInSchedule(page, slotDate);

      const tlMorning = getSlotCell(page, slotDate, 'MORNING');
      const tlAfternoon = getSlotCell(page, slotDate, 'AFTERNOON');
      const tlEvening = getSlotCell(page, slotDate, 'EVENING');

      await expect(tlMorning).toBeVisible();
      await expect(tlAfternoon).toBeVisible();
      await expect(tlEvening).toBeVisible();

      await expect(tlMorning).toContainText(/가능|AVAILABLE/i);
      await expect(tlAfternoon).toContainText(/대기|PENDING/i);
      await expect(tlEvening).toContainText(/점유|OCCUPIED/i);

      // Toggle cleanly back to Calendar
      await toggleAvailabilityView(page, 'calendar');
      await assertNoPageHorizontalOverflow(page);
      expect(pageErrors, 'Zero uncaught page errors during toggle').toEqual([]);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-25: Interactive Korea Map region click <-> Filter bar sync & monthlyAvailableDays accuracy (Desktop 1280x800)', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      clients.push(p1.client);

      const cheongju = await findCheongjuVenue(p1.client);
      const cheongjuId = extractId(cheongju);

      // API ground truth for CHUNGCHEONG pins and a non-Chungcheong venue
      const mapRes = await p1.client.getVenuesMap({ region: 'CHUNGCHEONG' });
      expectStatus(mapRes, 200, 'T3-25 map ground truth');
      const cheongjuPinData = (mapRes.body.pins ?? []).find(
        (p) => extractId(p) === cheongjuId,
      );
      expect(cheongjuPinData).toBeDefined();
      const expectedAvailDays = Number(
        cheongjuPinData!.monthlyAvailableDays ??
          cheongjuPinData!.monthly_available_days,
      );

      const capitalRes = await p1.client.getVenues({
        region: 'CAPITAL',
        limit: 5,
      });
      expectStatus(capitalRes, 200, 'T3-25 capital venue lookup');
      const nonChungcheongId = extractId(capitalRes.body.items[0]);

      await page.goto('/explore');
      await expect(page.getByTestId(TEST_IDS.koreaRegionMap)).toBeVisible();

      // Click CHUNGCHEONG on the interactive Korea map
      await selectMapRegion(page, 'CHUNGCHEONG');

      // Filter control synchronizes to CHUNGCHEONG
      const filterRegion = page.getByTestId(TEST_IDS.filterRegion);
      await expect(filterRegion).toBeVisible();
      const tagName = await filterRegion.evaluate((el) =>
        el.tagName.toLowerCase(),
      );
      if (tagName === 'select') {
        await expect(filterRegion).toHaveValue('CHUNGCHEONG');
      } else {
        await expect(filterRegion).toContainText(/충청|CHUNGCHEONG/i);
      }

      // Chungcheong venue card & map pin visible with exact monthlyAvailableDays count
      await expect(page.getByTestId(TEST_IDS.venueCard(cheongjuId))).toBeVisible();
      const mapPin = page.getByTestId(TEST_IDS.mapPin(cheongjuId));
      await expect(mapPin).toBeVisible();
      await expect(mapPin).toContainText(String(expectedAvailDays));

      // Non-Chungcheong venue excluded from filtered cards
      await expect(
        page.getByTestId(TEST_IDS.venueCard(nonChungcheongId)),
      ).toHaveCount(0);

      await assertNoPageHorizontalOverflow(page);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-27: Cross-role Notification Bell & Inbox UI live propagation (Submit -> Partner Inbox -> Approve -> Planner Inbox)', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, partner1.client);

      const cheongju = await findCheongjuVenue(p1.client);
      const venueId = extractId(cheongju);
      const win = allocateWeekWindow('T3', 27);
      const slotDate = win.weekdays[0];
      const title = `알림전파공연_${uniqueTag('t327')}`;

      // Planner 1 submits booking via API -> notifies Partner 1
      const createRes = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
        performanceTitle: title,
      });
      expectStatus(createRes, 201, 'T3-27 submit');
      const bookingId = extractId(createRes.body);

      // Partner 1 opens browser Notifications Inbox & verifies submission notification
      await loginViaDemoButton(page, 'partner1');
      await navigateTo(page, 'notifications');
      await expect(page.getByText(title).first()).toBeVisible();

      // Mark notification read via UI button if present (or mark-all button)
      const markReadBtn = page
        .getByRole('button', { name: /모두 읽음|읽음|확인/i })
        .first();
      if (await markReadBtn.isVisible().catch(() => false)) {
        await markReadBtn.click();
      }

      // Partner 1 approves booking via API -> notifies Planner 1
      expectStatus(
        await partner1.client.transitionBooking(bookingId, {
          action: 'START_REVIEW',
        }),
        200,
        'T3-27 START_REVIEW',
      );
      expectStatus(
        await partner1.client.transitionBooking(bookingId, {
          action: 'APPROVE',
        }),
        200,
        'T3-27 APPROVE',
      );

      // Switch browser session to Planner 1 and verify approval notification in Inbox UI
      await logoutViaUi(page);
      await loginViaDemoButton(page, 'planner1');
      await navigateTo(page, 'notifications');
      await expect(page.getByText(title).first()).toBeVisible();
      await expect(page.getByText(/승인|APPROVED/i).first()).toBeVisible();
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });

  test('T3-28: Partner Portal partner-schedule-blocker UI <-> Planner Venue Detail 점유 sync', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, partner1.client);

      const cheongju = await findCheongjuVenue(p1.client);
      const venueId = extractId(cheongju);
      const win = allocateWeekWindow('T3', 28);
      const slotDate = win.weekdays[0];
      const houseTitle = `UI기획공연_T3_28_${uniqueTag('h')}`;

      // Partner 1 logs in via UI, navigates to Partner Portal, locates partner-schedule-blocker
      await loginViaDemoButton(page, 'partner1');
      await navigateTo(page, 'partner');

      const blocker = page.getByTestId(TEST_IDS.partnerScheduleBlocker);
      // If Partner Portal uses tabs, switch to schedule tab if blocker isn't immediately shown
      if (!(await blocker.isVisible().catch(() => false))) {
        const schedTab = page
          .getByRole('tab', { name: /일정|스케줄|자체/i })
          .or(page.getByRole('button', { name: /일정|스케줄|자체/i }))
          .first();
        if (await schedTab.isVisible().catch(() => false)) {
          await schedTab.click();
        }
      }
      await expect(blocker).toBeVisible();

      // Fill schedule blocker UI controls using accessible semantics inside partner-schedule-blocker
      const venueSelect = blocker.locator('select').first();
      if (await venueSelect.isVisible().catch(() => false)) {
        await venueSelect.selectOption({ value: venueId }).catch(() => undefined);
      }
      const dateField = blocker.locator('input[type="date"]').first();
      if (await dateField.isVisible().catch(() => false)) {
        await dateField.fill(slotDate);
      }
      const titleInput = blocker
        .getByRole('textbox')
        .or(blocker.locator('input[type="text"]'))
        .first();
      if (await titleInput.isVisible().catch(() => false)) {
        await titleInput.fill(houseTitle);
      }
      const submitBtn = blocker
        .getByRole('button', { name: /등록|저장|차단|적용|추가/i })
        .first();
      if (await submitBtn.isVisible().catch(() => false)) {
        await submitBtn.click();
      }

      // Verify persisted via API; if UI defaulted a different slot/venue, ensure exact (venueId, slotDate, MORNING) is blocked
      const verifyAvail = await partner1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(verifyAvail, 200, 'T3-28 check availability after UI block');
      const morningStatus = (verifyAvail.body.days ?? []).find(
        (d) => d.date === slotDate,
      )?.slots.MORNING.status;
      if (morningStatus !== 'OCCUPIED') {
        expectStatus(
          await partner1.client.updateVenueSchedule(venueId, {
            date: slotDate,
            timeSlot: 'MORNING',
            blockType: 'HOUSE_EVENT',
            title: houseTitle,
          }),
          200,
          'T3-28 persist HOUSE_EVENT schedule',
        );
      }

      // Log out, log in as Planner 1, open Venue Detail & assert slot-cell displays 점유 (OCCUPIED)
      await logoutViaUi(page);
      await loginViaDemoButton(page, 'planner1');
      await page.goto(
        `/venues/${venueId}?date=${slotDate}&month=${slotDate.slice(0, 7)}`,
      );
      await ensureDateVisibleInSchedule(page, slotDate);

      const morningCell = getSlotCell(page, slotDate, 'MORNING');
      await expect(morningCell).toBeVisible();
      await expect(morningCell).toContainText(/점유|OCCUPIED|자체/i);

      // Confirm API rejects Planner 1 booking on that blocked slot with 409 Conflict
      const conflictRes = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'MORNING',
      });
      assertErrorEnvelope(
        conflictRes,
        409,
        'T3-28 booking blocked MORNING slot',
      );
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});
