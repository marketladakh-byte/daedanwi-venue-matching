import { expect, test } from '@playwright/test';
import {
  ApiClient,
  driveBookingToConfirmed,
  expectStatus,
  extractId,
  extractVenue,
  findCheongjuVenue,
  findVenuesByPartner,
  loginAs,
  registerFreshUser,
} from '../helpers/api';
import { CHEONGJU_VENUE_NAME, TEST_IDS } from '../helpers/constants';
import {
  assertValidKoreanPdf,
  assertXlsxContent,
  parseAndValidateXlsx,
} from '../helpers/exportValidators';
import { allocateWeekWindow, uniqueTag } from '../helpers/slotAllocator';
import {
  assertNoPageHorizontalOverflow,
  captureDownloadBuffer,
  loginViaUi,
  navigateTo,
} from '../helpers/ui';

test.describe('Tier 4 Workload T4-10 (AC-11) — Planner Analytics Dashboard & Real Browser .xlsx/.pdf Downloads', () => {
  test('T4-10: Planner analytics UI totals + real browser download of UTF-8 .xlsx & Korean-font .pdf with tenant isolation', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      const plannerA = await registerFreshUser({
        role: 'PLANNER',
        prefix: 't4_10_plannerA',
        organization: '정산검증기획사A',
      });
      const plannerB = await registerFreshUser({
        role: 'PLANNER',
        prefix: 't4_10_plannerB',
        organization: '비공개기획사B',
      });
      const partner1 = await loginAs('partner1');
      const partner2 = await loginAs('partner2');
      clients.push(
        plannerA.client,
        plannerB.client,
        partner1.client,
        partner2.client,
      );

      const cheongju = await findCheongjuVenue(plannerA.client);
      const cheongjuId = extractId(cheongju);
      const cheongjuDetail = extractVenue(
        (await plannerA.client.getVenue(cheongjuId)).body,
      );
      const ancFees = (cheongjuDetail.ancillaryFees ??
        cheongjuDetail.ancillary_fees ??
        []) as Array<Record<string, unknown>>;
      const ancillaryItems =
        ancFees.length > 0
          ? [{ feeId: extractId(ancFees[0]), quantity: 1 }]
          : undefined;

      const p2Venues = await findVenuesByPartner(partner2.client);
      const p2VenueId = extractId(p2Venues[0]);

      const win = allocateWeekWindow('T4', 10);
      const slotDate = win.weekdays[0];
      const titleA = `기획자A_정산검증공연_T4_10_${uniqueTag('a')}`;
      const titleB = `기획자B_비밀공연_T4_10_${uniqueTag('b')}`;

      // 1. Confirm Planner A booking (FULL CARD) on Cheongju & Planner B booking on Partner 2 venue
      await driveBookingToConfirmed({
        plannerClient: plannerA.client,
        partnerClient: partner1.client,
        venueId: cheongjuId,
        slotDate,
        timeSlot: 'AFTERNOON',
        method: 'CARD',
        paymentType: 'FULL',
        ancillaryItems,
        performanceTitle: titleA,
      });

      await driveBookingToConfirmed({
        plannerClient: plannerB.client,
        partnerClient: partner2.client,
        venueId: p2VenueId,
        slotDate,
        timeSlot: 'EVENING',
        method: 'CARD',
        paymentType: 'FULL',
        performanceTitle: titleB,
      });

      // Capture exact API ground truth for Planner A
      const apiAnalytics = await plannerA.client.getPlannerAnalytics();
      expectStatus(apiAnalytics, 200, 'T4-10 plannerA analytics');
      expect(apiAnalytics.body.totalPaidKrw).toBeGreaterThan(0);

      // 2. Planner A logs in via browser UI & opens Planner Analytics dashboard
      await loginViaUi(page, plannerA.email, plannerA.password);
      await navigateTo(page, 'planner-analytics');

      // Assert dashboard renders 충청권 history, formatted totalPaidKrw, and ZERO leak of Planner B
      const formattedTotal = apiAnalytics.body.totalPaidKrw.toLocaleString('ko-KR');
      await expect(page.getByText(/충청권|CHUNGCHEONG/).first()).toBeVisible();
      await expect(
        page
          .getByText(formattedTotal)
          .or(page.getByText(String(apiAnalytics.body.totalPaidKrw)))
          .first(),
      ).toBeVisible();
      await expect(page.getByText(titleB)).toHaveCount(0);

      // 3. Real browser download of .xlsx via btn-export-xlsx -> parseAndValidateXlsx + Korean & isolation checks
      const xlsxDownload = await captureDownloadBuffer(
        page,
        TEST_IDS.btnExportXlsx,
      );
      expect(xlsxDownload.filename.toLowerCase()).toMatch(/\.xlsx$/);
      const parsedXlsx = parseAndValidateXlsx(xlsxDownload.buffer);
      assertXlsxContent(parsedXlsx, {
        mustContain: [CHEONGJU_VENUE_NAME, titleA],
        mustNotContain: [titleB],
      });

      // 4. Real browser download of .pdf via btn-export-pdf -> assertValidKoreanPdf (embedded Korean font & isolation)
      const pdfDownload = await captureDownloadBuffer(
        page,
        TEST_IDS.btnExportPdf,
      );
      expect(pdfDownload.filename.toLowerCase()).toMatch(/\.pdf$/);
      assertValidKoreanPdf(pdfDownload.buffer, {
        minBytes: 1024,
        requireEmbeddedFont: true,
        forbiddenTokens: [titleB],
      });

      await assertNoPageHorizontalOverflow(page);
      expect(pageErrors).toEqual([]);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});
