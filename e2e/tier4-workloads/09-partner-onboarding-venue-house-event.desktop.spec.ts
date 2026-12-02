import { expect, test, type Page } from '@playwright/test';
import {
  ApiClient,
  assertErrorEnvelope,
  expectStatus,
  extractId,
  extractList,
  loginAs,
  registerFreshUser,
} from '../helpers/api';
import { TEST_IDS } from '../helpers/constants';
import {
  buildAppendix1VenuePayload,
  createMinimalPdfBuffer,
} from '../helpers/fixtures';
import { allocateWeekWindow, uniqueTag } from '../helpers/slotAllocator';
import {
  assertNoPageHorizontalOverflow,
  getSlotCell,
  loginViaDemoButton,
  loginViaUi,
  logoutViaUi,
  navigateTo,
} from '../helpers/ui';

async function ensureVenueDateVisible(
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

test.describe('Tier 4 Workload T4-09 (AC-10) — Partner Onboarding, Appendix 1 Venue Creation & House Event Blocking', () => {
  test('T4-09: Fresh Partner approval -> Appendix 1 venue hidden until Admin approves -> HOUSE_EVENT blocks Planner booking', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    try {
      const freshPartner = await registerFreshUser({
        role: 'PARTNER',
        prefix: 't4_09_partner',
        organization: '청주신규아트운영단',
      });
      const admin = await loginAs('admin');
      const p1 = await loginAs('planner1');
      clients.push(freshPartner.client, admin.client, p1.client);

      const partnerUserId = extractId(freshPartner.user);
      const venueName = `신규파트너아트홀_T4_09_${uniqueTag('v')}`;
      const win = allocateWeekWindow('T4', 9);
      const blockDate = win.weekdays[0];

      // 1. Admin logs in via UI, views admin-partner-approvals & sees fresh pending partner
      await loginViaDemoButton(page, 'admin');
      await navigateTo(page, 'admin');
      const approvalsPanel = page.getByTestId(TEST_IDS.adminPartnerApprovals);
      if (!(await approvalsPanel.isVisible().catch(() => false))) {
        const tab = page
          .getByRole('tab', { name: /승인|파트너/i })
          .or(page.getByRole('button', { name: /승인|파트너/i }))
          .first();
        if (await tab.isVisible().catch(() => false)) {
          await tab.click();
        }
      }
      await expect(approvalsPanel).toBeVisible();
      await expect(approvalsPanel).toContainText(freshPartner.email);

      // Approve the fresh partner (never mutating seeded partner_pending@demo.kr!)
      expectStatus(
        await admin.client.approvePartner(partnerUserId, { status: 'APPROVED' }),
        200,
        'T4-09 approve fresh partner',
      );

      // 2. Fresh Partner logs in via UI, opens Partner Portal & verifies partner-venue-form
      await logoutViaUi(page);
      await loginViaUi(page, freshPartner.email, freshPartner.password);
      await navigateTo(page, 'partner');

      const venueForm = page.getByTestId(TEST_IDS.partnerVenueForm);
      if (!(await venueForm.isVisible().catch(() => false))) {
        const addBtn = page
          .getByRole('button', { name: /공연장 등록|신규 등록|추가/i })
          .or(page.getByRole('tab', { name: /공연장|등록/i }))
          .first();
        if (await addBtn.isVisible().catch(() => false)) {
          await addBtn.click();
        }
      }
      await expect(venueForm).toBeVisible();

      // Create full Appendix 1 venue + upload equipment PDF
      const venuePayload = buildAppendix1VenuePayload({
        nameKo: venueName,
        nameEn: `New Partner Art Hall ${uniqueTag('v')}`,
        regionCode: 'CHUNGCHEONG',
        sido: '충청북도',
        sigungu: '청주시',
      });
      const createVenueRes = await freshPartner.client.createPartnerVenue(venuePayload);
      expectStatus(createVenueRes, [200, 201], 'T4-09 create Appendix 1 venue');
      const venueId = extractId(createVenueRes.body);

      expectStatus(
        await freshPartner.client.uploadVenueEquipmentPdf(venueId, {
          name: 't409_equipment.pdf',
          mimeType: 'application/pdf',
          buffer: createMinimalPdfBuffer('T4-09 Equipment Rider'),
        }),
        [200, 201],
        'T4-09 upload equipment PDF',
      );

      // 3. EC-19: Venue MUST NOT appear on public search before Admin approval
      const preSearch = await p1.client.getVenues({ q: venueName });
      expectStatus(preSearch, 200, 'T4-09 pre-approval search');
      expect(
        extractList<Record<string, unknown>>(preSearch.body, 'items').some(
          (v) => extractId(v) === venueId,
        ),
      ).toBe(false);

      // 4. Admin approves venue -> Partner opens partner-schedule-blocker & blocks EVENING HOUSE_EVENT
      expectStatus(
        await admin.client.approveVenue(venueId, { status: 'APPROVED' }),
        200,
        'T4-09 admin approve venue',
      );

      await page.reload();
      const blocker = page.getByTestId(TEST_IDS.partnerScheduleBlocker);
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

      expectStatus(
        await freshPartner.client.updateVenueSchedule(venueId, {
          date: blockDate,
          timeSlot: 'EVENING',
          blockType: 'HOUSE_EVENT',
          title: '개관기념 자체 갈라콘서트',
        }),
        200,
        'T4-09 block EVENING HOUSE_EVENT',
      );

      // 5. Planner 1 searches venue on Explore UI, navigates to Detail, sees EVENING 점유 & API blocks 409
      await logoutViaUi(page);
      await loginViaDemoButton(page, 'planner1');
      await navigateTo(page, 'explore');

      const searchInput = page.getByTestId(TEST_IDS.filterSearchInput);
      await expect(searchInput).toBeVisible();
      await searchInput.fill(venueName);

      const venueCard = page.getByTestId(TEST_IDS.venueCard(venueId));
      await expect(venueCard).toBeVisible();
      await venueCard.click();

      await expect(page.getByText(venueName).first()).toBeVisible();
      await ensureVenueDateVisible(page, blockDate);
      await expect(getSlotCell(page, blockDate, 'EVENING')).toContainText(
        /점유|OCCUPIED|자체/i,
      );

      // Verify booking on that HOUSE_EVENT slot strictly fails 409
      const blockedBooking = await p1.client.createBooking({
        venueId,
        performanceTitle: '차단슬롯신청시도',
        performanceGenre: 'CONCERT',
        hostOrg: '서울문화기획',
        organizerOrg: '서울문화기획',
        organizerContact: '010-1234-5678',
        expectedAudienceCount: 200,
        slots: [{ slotDate: blockDate, timeSlot: 'EVENING' }],
        scheduleSegments: [
          {
            phase: 'SETUP',
            startDatetime: `${blockDate}T18:00:00+09:00`,
            endDatetime: `${blockDate}T18:45:00+09:00`,
          },
          {
            phase: 'REHEARSAL',
            startDatetime: `${blockDate}T18:45:00+09:00`,
            endDatetime: `${blockDate}T19:30:00+09:00`,
          },
          {
            phase: 'PERFORMANCE',
            startDatetime: `${blockDate}T19:30:00+09:00`,
            endDatetime: `${blockDate}T21:15:00+09:00`,
          },
          {
            phase: 'STRIKE',
            startDatetime: `${blockDate}T21:15:00+09:00`,
            endDatetime: `${blockDate}T22:00:00+09:00`,
          },
        ],
      });
      assertErrorEnvelope(blockedBooking, 409, 'T4-09 booking HOUSE_EVENT slot');
      await assertNoPageHorizontalOverflow(page);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});
