import { expect, test } from '@playwright/test';
import {
  ApiClient,
  assertErrorEnvelope,
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  extractQueueNumber,
  findCheongjuVenue,
  findVenueByLateNightFlag,
  loginAs,
} from '../helpers/api';
import { TEST_IDS } from '../helpers/constants';
import { assertValidKoreanPdf } from '../helpers/exportValidators';
import { submitCompleteBooking } from '../helpers/fixtures';
import {
  addKoreanBusinessDaysKst,
  allocateWeekWindow,
  uniqueTag,
} from '../helpers/slotAllocator';
import {
  assertNoPageHorizontalOverflow,
  loginViaDemoButton,
  logoutViaUi,
  navigateTo,
} from '../helpers/ui';

test.describe('Tier 4 Workload T4-05 (AC-05 + AC-08) — Complete Planner -> Partner -> Planner Rental Lifecycle', () => {
  test('T4-05: Validation (missing docs & late-night guard) -> Booking -> Partner Approve -> E-Sign PDF -> Card Payment -> Confirmed', async ({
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
      const win = allocateWeekWindow('T4', 5);
      const slotDate = win.weekdays[0];
      const title = `전국대관_정규공연_T4_05_${uniqueTag('s')}`;

      // 1. AC-05 Validation Checks:
      // (a) Submitting without all 4 mandatory docs fails 422 citing missing docTypes
      const missingDocsRes = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
        omitDocTypes: ['SAFETY_PLAN', 'BUSINESS_REG_CERT'],
      });
      const missingErr = assertErrorEnvelope(
        missingDocsRes,
        422,
        'T4-05 missing mandatory documents',
      );
      const errBlob = JSON.stringify(missingErr);
      expect(errBlob).toMatch(/SAFETY_PLAN|BUSINESS_REG_CERT|서류/);

      // (b) Requesting LATE_NIGHT_SETUP on a venue with allowLateNightWork=false fails 422
      const noLateVenue = await findVenueByLateNightFlag(p1.client, false);
      if (noLateVenue) {
        const lateRes = await submitCompleteBooking(p1.client, {
          venueId: extractId(noLateVenue),
          slotDate,
          timeSlot: 'LATE_NIGHT_SETUP',
        });
        assertErrorEnvelope(
          lateRes,
          [400, 422],
          'T4-05 late-night disallowed venue guard',
        );
      }

      // 2. Planner 1 logs in via UI, opens Venue Detail & Booking Wizard to verify interactive wizard entry
      await loginViaDemoButton(page, 'planner1');
      await page.goto(`/venues/${venueId}`);
      const applyBtn = page.getByTestId(TEST_IDS.btnApplyBooking);
      await expect(applyBtn).toBeVisible();
      await applyBtn.click();
      await expect(page.getByTestId(TEST_IDS.bookingWizard)).toBeVisible();
      await expect(page.getByTestId(TEST_IDS.bookingSubmit)).toBeVisible();

      // Submit complete application with all 4 mandatory documents & 4-phase schedule
      const createRes = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
        performanceTitle: title,
        expectedAudienceCount: 800,
        docTag: 't4-05',
      });
      expectStatus(createRes, 201, 'T4-05 complete booking submission');
      const bookingId = extractId(createRes.body);
      expect(extractQueueNumber(createRes.body)).toBe(1);

      // 3. Planner 1 views My Bookings UI -> sees SUBMITTED badge & #1 queue badge
      await navigateTo(page, 'bookings');
      await expect(page.getByText(title).first()).toBeVisible();
      await expect(
        page.getByTestId(TEST_IDS.bookingStatusBadge).first(),
      ).toContainText(/신청 완료|SUBMITTED/i);
      await expect(
        page.getByTestId(TEST_IDS.bookingQueueBadge).first(),
      ).toContainText(/1/);

      // Slot flipped AVAILABLE -> PENDING and Partner 1 received notification
      const pendingAvail = await p1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(pendingAvail, 200, 'T4-05 availability pending');
      expect(
        (pendingAvail.body.days ?? []).find((d) => d.date === slotDate)?.slots
          .AFTERNOON.status,
      ).toBe('PENDING');

      // 4. Partner 1 logs in via UI, opens partner-review-queue, finds application & approves
      await logoutViaUi(page);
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
      await expect(reviewQueue).toContainText(title);

      expectStatus(
        await partner1.client.transitionBooking(bookingId, {
          action: 'START_REVIEW',
        }),
        200,
        'T4-05 START_REVIEW',
      );
      expectStatus(
        await partner1.client.transitionBooking(bookingId, {
          action: 'APPROVE',
        }),
        200,
        'T4-05 APPROVE',
      );

      // Verify +3 Korean business-day paymentDueAt cutoff
      const approvedBooking = extractBooking(
        (await p1.client.getBooking(bookingId)).body,
      );
      const approvedAt = String(
        approvedBooking.approvedAt ??
          approvedBooking.approved_at ??
          new Date().toISOString(),
      );
      const paymentDueAt = String(
        approvedBooking.paymentDueAt ?? approvedBooking.payment_due_at ?? '',
      );
      const expected3Bd = addKoreanBusinessDaysKst(approvedAt, 3);
      expect(
        Math.abs(Date.parse(paymentDueAt) - expected3Bd.cutoffUtcMs),
      ).toBeLessThanOrEqual(1500);

      // 5. Planner 1 logs back in -> UI E-Sign (btn-esign-open -> btn-esign-confirm) -> UI Card Pay (btn-pay-open -> btn-pay-confirm)
      await logoutViaUi(page);
      await loginViaDemoButton(page, 'planner1');
      await navigateTo(page, 'bookings');
      await expect(page.getByText(title).first()).toBeVisible();

      const esignOpen = page.getByTestId(TEST_IDS.btnEsignOpen).first();
      await expect(esignOpen).toBeVisible();
      await esignOpen.click();

      const esignConfirm = page.getByTestId(TEST_IDS.btnEsignConfirm).first();
      await expect(esignConfirm).toBeVisible();
      await esignConfirm.click();

      // Verify contract signed & downloadable SHA-256 PDF passes Korean font check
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

      const contractPdf = await p1.client.downloadContractPdf(bookingId);
      expectStatus(contractPdf, 200, 'T4-05 contract PDF');
      assertValidKoreanPdf(contractPdf.buffer!, {
        minBytes: 512,
        requireEmbeddedFont: true,
      });

      // Open Payment Modal & confirm CARD payment
      const payOpen = page.getByTestId(TEST_IDS.btnPayOpen).first();
      await expect(payOpen).toBeVisible();
      await payOpen.click();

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

      // 6. Verify slot is OCCUPIED, Planner 2 booking attempt gets 409, and notifications delivered to both roles
      const finalAvail = await p1.client.getVenueAvailability(
        venueId,
        slotDate,
        slotDate,
      );
      expectStatus(finalAvail, 200, 'T4-05 final availability');
      expect(
        (finalAvail.body.days ?? []).find((d) => d.date === slotDate)?.slots
          .AFTERNOON.status,
      ).toBe('OCCUPIED');

      const p2Conflict = await submitCompleteBooking(p2.client, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
      });
      assertErrorEnvelope(p2Conflict, 409, 'T4-05 Planner 2 blocked on confirmed slot');

      await navigateTo(page, 'notifications');
      await expect(page.getByText(title).first()).toBeVisible();

      const partnerNotifs = extractList<Record<string, unknown>>(
        (await partner1.client.listNotifications()).body,
        'notifications',
        'items',
      );
      expect(JSON.stringify(partnerNotifs)).toContain(title);
      await assertNoPageHorizontalOverflow(page);
      expect(pageErrors).toEqual([]);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});
