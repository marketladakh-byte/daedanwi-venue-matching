import { expect, test } from '@playwright/test';
import {
  ApiClient,
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import { TEST_IDS } from '../helpers/constants';
import {
  createSupplementDoc,
  submitCompleteBooking,
} from '../helpers/fixtures';
import { allocateWeekWindow, uniqueTag } from '../helpers/slotAllocator';
import {
  assertNoPageHorizontalOverflow,
  loginViaDemoButton,
  navigateTo,
} from '../helpers/ui';

test.describe('Tier 4 Workload T4-07 (AC-07) — Supplement Request <-> Re-Upload & Conditional Approval', () => {
  test('T4-07: Supplement request -> UI notification & status -> v2 re-upload -> conditional approval -> VIRTUAL_ACCOUNT confirmed', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    try {
      const p1 = await loginAs('planner1');
      const partner1 = await loginAs('partner1');
      clients.push(p1.client, partner1.client);

      const cheongju = await findCheongjuVenue(p1.client);
      const venueId = extractId(cheongju);
      const win = allocateWeekWindow('T4', 7);
      const slotDate = win.weekdays[0];
      const title = `보완심사_테스트공연_T4_07_${uniqueTag('s')}`;
      const suppReason = '안전 관리 계획서에 소방 점검표 추가 필요';
      const condTerms = '관객 퇴장 동선 안내요원 4명 배치';

      // 1. Planner 1 submits booking
      const createRes = await submitCompleteBooking(p1.client, {
        venueId,
        slotDate,
        timeSlot: 'MORNING',
        performanceTitle: title,
        docTag: 't4-07-v1',
      });
      expectStatus(createRes, 201, 'T4-07 submit');
      const bookingId = extractId(createRes.body);

      // 2. Partner 1 requests supplement
      expectStatus(
        await partner1.client.transitionBooking(bookingId, {
          action: 'START_REVIEW',
        }),
        200,
        'T4-07 START_REVIEW',
      );
      expectStatus(
        await partner1.client.transitionBooking(bookingId, {
          action: 'REQUEST_SUPPLEMENT',
          reason: suppReason,
        }),
        200,
        'T4-07 REQUEST_SUPPLEMENT',
      );

      // 3. Planner 1 checks browser Notifications & My Bookings -> sees 보완 대기 (SUPPLEMENT_REQUESTED)
      await loginViaDemoButton(page, 'planner1');
      await navigateTo(page, 'notifications');
      await expect(page.getByText(/보완|SUPPLEMENT/i).first()).toBeVisible();

      await navigateTo(page, 'bookings');
      await expect(page.getByText(title).first()).toBeVisible();
      await expect(
        page.getByTestId(TEST_IDS.bookingStatusBadge).first(),
      ).toContainText(/보완 대기|SUPPLEMENT_REQUESTED/i);

      // 4. Planner 1 re-uploads revised SAFETY_PLAN (v2) -> auto-transitions back to UNDER_REVIEW
      const v2Doc = createSupplementDoc(2, 'pdf');
      expectStatus(
        await p1.client.uploadBookingDocument(bookingId, 'SAFETY_PLAN', v2Doc, {
          supplementNote: '소방 점검표 보완 완료',
        }),
        [200, 201],
        'T4-07 upload SAFETY_PLAN v2',
      );

      const afterReupload = extractBooking(
        (await p1.client.getBooking(bookingId)).body,
      );
      expect(afterReupload.status).toBe('UNDER_REVIEW');

      // Verify both v1 and v2 SAFETY_PLAN versions preserved
      const docs = (afterReupload.documents ??
        afterReupload.docs ??
        []) as Array<Record<string, unknown>>;
      const safetyDocs = docs.filter(
        (d) => (d.docType ?? d.doc_type) === 'SAFETY_PLAN',
      );
      expect(safetyDocs.length).toBeGreaterThanOrEqual(2);

      // Verify Partner 1 received re-upload notification
      const partnerNotifs = extractList<Record<string, unknown>>(
        (await partner1.client.listNotifications()).body,
        'notifications',
        'items',
      );
      expect(
        partnerNotifs.some((n) => {
          const s = JSON.stringify(n);
          return s.includes('보완') || s.includes('재업로드') || s.includes(title);
        }),
      ).toBe(true);

      await page.reload();
      await expect(page.getByText(title).first()).toBeVisible();
      await expect(
        page.getByTestId(TEST_IDS.bookingStatusBadge).first(),
      ).toContainText(/서류 심사 중|UNDER_REVIEW/i);

      // 5. Partner 1 issues CONDITIONAL_APPROVE -> Planner 1 accepts conditions -> APPROVED
      expectStatus(
        await partner1.client.transitionBooking(bookingId, {
          action: 'CONDITIONAL_APPROVE',
          conditions: condTerms,
        }),
        200,
        'T4-07 CONDITIONAL_APPROVE',
      );
      expectStatus(
        await p1.client.transitionBooking(bookingId, {
          action: 'ACCEPT_CONDITIONS',
        }),
        200,
        'T4-07 ACCEPT_CONDITIONS',
      );

      let booking = extractBooking((await p1.client.getBooking(bookingId)).body);
      if (booking.status !== 'APPROVED') {
        expectStatus(
          await partner1.client.transitionBooking(bookingId, { action: 'APPROVE' }),
          200,
          'T4-07 promote to APPROVED',
        );
        booking = extractBooking((await p1.client.getBooking(bookingId)).body);
      }
      expect(booking.status).toBe('APPROVED');

      // 6. Complete E-Sign + VIRTUAL_ACCOUNT payment -> CONFIRMED
      expectStatus(await p1.client.signContract(bookingId), [200, 201], 'T4-07 sign');
      expectStatus(
        await p1.client.payBooking(bookingId, {
          method: 'VIRTUAL_ACCOUNT',
          paymentType: 'DEPOSIT',
          idempotencyKey: uniqueTag('t407_va'),
        }),
        [200, 201],
        'T4-07 VIRTUAL_ACCOUNT pay',
      );

      await page.reload();
      await expect(page.getByText(title).first()).toBeVisible();
      await expect(
        page.getByTestId(TEST_IDS.bookingStatusBadge).first(),
      ).toContainText(/최종 확정|CONFIRMED/i);
      await assertNoPageHorizontalOverflow(page);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});
