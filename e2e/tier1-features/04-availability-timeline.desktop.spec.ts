import { expect, test } from '@playwright/test';
import {
  createAnonymousClient,
  expectStatus,
  extractId,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import {
  SCHEDULE_PHASES,
  SLOT_STATUSES,
  TEST_IDS,
  TIME_SLOTS,
} from '../helpers/constants';
import { submitCompleteBooking } from '../helpers/fixtures';
import { allocateDate, allocateWeekWindow } from '../helpers/slotAllocator';
import { selectMapRegion, toggleAvailabilityView } from '../helpers/ui';

test.describe('Tier 1 — F-07 Real-Time Availability Matrix & Desktop Calendar/Timeline Toggle', () => {
  test('T1-F07-01: 7-day availability matrix exposes all 5 time slots with valid status, blockSource, and queueCount', async () => {
    const client = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(client);
      const cheongjuId = extractId(cheongju);
      const win = allocateWeekWindow('T1', 4);

      const res = await client.getVenueAvailability(
        cheongjuId,
        win.startDate,
        win.endDate,
      );
      expectStatus(res, 200, 'T1-F07-01:availability');

      expect(String(res.body.venueId)).toBe(cheongjuId);
      expect(typeof res.body.allowLateNightWork).toBe('boolean');
      expect(res.body.days.length).toBe(7);

      for (const day of res.body.days) {
        expect(win.dates).toContain(day.date);
        for (const slot of TIME_SLOTS) {
          const cell = day.slots[slot];
          expect(cell, `Missing slot ${slot} on ${day.date}`).toBeDefined();
          expect(SLOT_STATUSES).toContain(cell.status);
          expect(cell.queueCount).toBeGreaterThanOrEqual(0);
          expect(cell.blockSource !== undefined).toBe(true);
        }
      }
    } finally {
      await client.dispose();
    }
  });

  test('T1-F07-02: Single date distinguishes AVAILABLE (MORNING), PENDING (AFTERNOON booking), and OCCUPIED (EVENING HOUSE_EVENT)', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const cheongjuId = extractId(cheongju);
      const date = allocateDate('T1', 1, 'WEEKDAY');

      const bookRes = await submitCompleteBooking(planner.client, {
        venueId: cheongjuId,
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(bookRes, 201, 'T1-F07-02:createBooking');

      const blockRes = await partner.client.updateVenueSchedule(cheongjuId, {
        date,
        timeSlot: 'EVENING',
        blockType: 'HOUSE_EVENT',
        title: '정기 기획공연',
      });
      expectStatus(blockRes, 200, 'T1-F07-02:blockEvening');

      const availRes = await planner.client.getVenueAvailability(
        cheongjuId,
        date,
        date,
      );
      expectStatus(availRes, 200, 'T1-F07-02:availability');
      const day = availRes.body.days.find((d) => d.date === date);
      expect(day).toBeDefined();

      expect(day!.slots.MORNING.status).toBe('AVAILABLE');
      expect(day!.slots.AFTERNOON.status).toBe('PENDING');
      expect(day!.slots.AFTERNOON.queueCount).toBe(1);
      expect(day!.slots.EVENING.status).toBe('OCCUPIED');
      expect(day!.slots.EVENING.blockSource).toBe('HOUSE_EVENT');
      expect(day!.slots.EVENING.blockTitle).toContain('정기 기획공연');
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F07-03: FULL_DAY composite booking marks MORNING/AFTERNOON/EVENING/FULL_DAY as PENDING while keeping LATE_NIGHT_SETUP unaffected', async () => {
    const planner = await loginAs('planner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const cheongjuId = extractId(cheongju);
      const date = allocateDate('T1', 2, 'WEEKDAY');

      const beforeAvail = await planner.client.getVenueAvailability(
        cheongjuId,
        date,
        date,
      );
      expectStatus(beforeAvail, 200, 'T1-F07-03:beforeAvail');
      const lateNightBefore =
        beforeAvail.body.days[0]?.slots.LATE_NIGHT_SETUP?.status;

      const bookRes = await submitCompleteBooking(planner.client, {
        venueId: cheongjuId,
        slotDate: date,
        timeSlot: 'FULL_DAY',
      });
      expectStatus(bookRes, 201, 'T1-F07-03:bookFullDay');

      const afterAvail = await planner.client.getVenueAvailability(
        cheongjuId,
        date,
        date,
      );
      expectStatus(afterAvail, 200, 'T1-F07-03:afterAvail');
      const day = afterAvail.body.days.find((d) => d.date === date)!;

      for (const slot of ['MORNING', 'AFTERNOON', 'EVENING', 'FULL_DAY'] as const) {
        expect(day.slots[slot].status).toBe('PENDING');
        expect(day.slots[slot].queueCount).toBeGreaterThanOrEqual(1);
      }
      expect(day.slots.LATE_NIGHT_SETUP.status).toBe(lateNightBefore);
    } finally {
      await planner.client.dispose();
    }
  });

  test('T1-F07-04: Availability endpoint exposes 4 chronological setup-to-strike phases for booked slot', async () => {
    const planner = await loginAs('planner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const cheongjuId = extractId(cheongju);
      const date = allocateDate('T1', 3, 'WEEKDAY');

      const bookRes = await submitCompleteBooking(planner.client, {
        venueId: cheongjuId,
        slotDate: date,
        timeSlot: 'AFTERNOON',
      });
      expectStatus(bookRes, 201, 'T1-F07-04:book');

      const availRes = await planner.client.getVenueAvailability(
        cheongjuId,
        date,
        date,
      );
      expectStatus(availRes, 200, 'T1-F07-04:availability');
      const afternoon = availRes.body.days.find((d) => d.date === date)?.slots
        .AFTERNOON;
      expect(afternoon).toBeDefined();
      expect(Array.isArray(afternoon!.phases)).toBe(true);

      const phases = afternoon!.phases ?? [];
      const phaseNames = phases.map((p) => String(p.phase ?? ''));
      for (const requiredPhase of SCHEDULE_PHASES) {
        expect(phaseNames).toContain(requiredPhase);
      }

      const startTimes = phases.map((p) =>
        Date.parse(String(p.startDatetime ?? p.start_datetime ?? '')),
      );
      for (let i = 1; i < startTimes.length; i += 1) {
        expect(startTimes[i]).toBeGreaterThanOrEqual(startTimes[i - 1]);
      }
    } finally {
      await planner.client.dispose();
    }
  });

  test('T1-F07-05: Desktop Venue Detail toggles cleanly between Calendar and Timeline with Korean 3-state slot labels', async ({
    page,
  }) => {
    const client = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(client);
      const cheongjuId = extractId(cheongju);

      await page.goto('/');
      await selectMapRegion(page, 'CHUNGCHEONG');
      const card = page.getByTestId(TEST_IDS.venueCard(cheongjuId));
      await expect(card).toBeVisible();
      await card.click();

      await toggleAvailabilityView(page, 'calendar');
      await expect(page.getByTestId(TEST_IDS.availabilityCalendar)).toBeVisible();

      await toggleAvailabilityView(page, 'timeline');
      const timeline = page.getByTestId(TEST_IDS.availabilityTimeline);
      await expect(timeline).toBeVisible();

      const slotCells = page.locator('[data-testid^="slot-cell-"]');
      expect(await slotCells.count()).toBeGreaterThan(0);
      await expect(slotCells.first()).toBeVisible();

      const timelineText = await timeline.innerText();
      expect(/가능|대기|점유/.test(timelineText)).toBe(true);
    } finally {
      await client.dispose();
    }
  });
});
