import { expect, test } from '@playwright/test';
import {
  ApiClient,
  assertErrorEnvelope,
  createAnonymousClient,
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  findVenuesByPartner,
  loginAs,
} from '../helpers/api';
import {
  DEMO_ACCOUNTS,
  REGION_CODES,
  REGION_NAMES_KO,
  TEST_IDS,
} from '../helpers/constants';
import { submitCompleteBooking } from '../helpers/fixtures';
import { allocateWeekWindow, uniqueTag } from '../helpers/slotAllocator';
import {
  assertNoPageHorizontalOverflow,
  loginViaDemoButton,
  navigateTo,
} from '../helpers/ui';

test.describe('Tier 4 Workload T4-12 (AC-13) — Admin Governance, CS Ticket Resolution & Cross-Role RBAC/IDOR Security', () => {
  test('T4-12: Unauthenticated 401/redirect, Cross-tenant IDOR 403, Admin Region 409, Last-Admin 400 & CS Ticket Resolution', async ({
    page,
  }) => {
    const clients: ApiClient[] = [];
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      const anon = await createAnonymousClient();
      const p1 = await loginAs('planner1');
      const p2 = await loginAs('planner2');
      const partner1 = await loginAs('partner1');
      const partner2 = await loginAs('partner2');
      const admin = await loginAs('admin');
      clients.push(
        anon,
        p1.client,
        p2.client,
        partner1.client,
        partner2.client,
        admin.client,
      );

      // 1. Unauthenticated API access MUST return strict 401
      assertErrorEnvelope(await anon.me(), 401, 'T4-12 anon /api/auth/me');
      assertErrorEnvelope(await anon.listBookings(), 401, 'T4-12 anon /api/bookings');
      assertErrorEnvelope(
        await anon.listPartnerVenues(),
        401,
        'T4-12 anon /api/partner/venues',
      );
      assertErrorEnvelope(
        await anon.listAdminUsers(),
        401,
        'T4-12 anon /api/admin/users',
      );
      assertErrorEnvelope(
        await anon.getPlannerAnalytics(),
        401,
        'T4-12 anon /api/planner/analytics',
      );

      // Unauthenticated browser navigation to /partner and /admin redirects to /login (or renders login form)
      for (const protectedRoute of ['/partner', '/admin']) {
        await page.goto(protectedRoute);
        await expect(
          page
            .getByTestId(TEST_IDS.loginEmail)
            .or(page.getByTestId(TEST_IDS.navLogin)),
        ).toBeVisible();
      }

      // 2. Role & Cross-Tenant IDOR Isolation (strict 403 Forbidden)
      assertErrorEnvelope(
        await p1.client.listPartnerVenues(),
        403,
        'T4-12 planner -> partner venues',
      );
      assertErrorEnvelope(
        await p1.client.listAdminUsers(),
        403,
        'T4-12 planner -> admin users',
      );
      assertErrorEnvelope(
        await p1.client.listAdminRegions(),
        403,
        'T4-12 planner -> admin regions',
      );

      const p2Venues = await findVenuesByPartner(partner2.client);
      expect(p2Venues.length).toBeGreaterThan(0);
      const p2VenueId = extractId(p2Venues[0]);

      const win = allocateWeekWindow('T4', 12);
      const slotDate = win.weekdays[0];

      // Create a Planner 2 booking on Partner 2's venue for IDOR tests
      const p2BookingRes = await submitCompleteBooking(p2.client, {
        venueId: p2VenueId,
        slotDate,
        timeSlot: 'MORNING',
        performanceTitle: `타기획자기밀공연_${uniqueTag('t412')}`,
      });
      expectStatus(p2BookingRes, 201, 'T4-12 create planner2 booking');
      const p2BookingId = extractId(p2BookingRes.body);
      const p2Detail = extractBooking(
        (await p2.client.getBooking(p2BookingId)).body,
      );
      const p2Docs = (p2Detail.documents ?? p2Detail.docs ?? []) as Array<
        Record<string, unknown>
      >;

      // Planner 1 blocked (403) from Planner 2's booking & proposal PDF
      assertErrorEnvelope(
        await p1.client.getBooking(p2BookingId),
        403,
        'T4-12 planner1 IDOR getBooking',
      );
      if (p2Docs.length > 0) {
        assertErrorEnvelope(
          await p1.client.downloadBookingDocument(
            p2BookingId,
            extractId(p2Docs[0]),
          ),
          403,
          'T4-12 planner1 IDOR downloadBookingDocument',
        );
      }

      // Partner 1 blocked (403) from Partner 2's venue edit, analytics, and booking on Partner 2's venue
      assertErrorEnvelope(
        await partner1.client.updatePartnerVenue(p2VenueId, {
          nameKo: '무단수정시도',
        }),
        403,
        'T4-12 partner1 IDOR update partner2 venue',
      );
      assertErrorEnvelope(
        await partner1.client.getPartnerAnalytics({ venueId: p2VenueId }),
        403,
        'T4-12 partner1 IDOR partner2 analytics',
      );
      assertErrorEnvelope(
        await partner1.client.getBooking(p2BookingId),
        403,
        'T4-12 partner1 IDOR booking on partner2 venue',
      );

      // 3. Planner 1 creates CS ticket -> Admin Portal UI governance checks & resolution
      const ticketSubject = `대관료 영수증 재발급 요청_T4_12_${uniqueTag('cs')}`;
      const csRes = await p1.client.createCsTicket({
        subject: ticketSubject,
        body: '법인카드 결제 영수증 재발급을 요청합니다.',
        category: 'PAYMENT',
      });
      expectStatus(csRes, [200, 201], 'T4-12 create CS ticket');
      const ticketId = extractId(csRes.body);

      // Admin logs into UI & verifies Region Master, Pending Partner Approvals, Last-Admin Guard, CS Tickets
      await loginViaDemoButton(page, 'admin');
      await navigateTo(page, 'admin');

      // (a) Admin Region Master lists all 5 regions; deleting active region returns 409
      const regionMaster = page.getByTestId(TEST_IDS.adminRegionMaster);
      if (!(await regionMaster.isVisible().catch(() => false))) {
        const tab = page
          .getByRole('tab', { name: /권역|마스터|지역/i })
          .or(page.getByRole('button', { name: /권역|마스터|지역/i }))
          .first();
        if (await tab.isVisible().catch(() => false)) {
          await tab.click();
        }
      }
      await expect(regionMaster).toBeVisible();
      for (const code of REGION_CODES) {
        await expect(regionMaster).toContainText(REGION_NAMES_KO[code]);
      }

      const adminRegions = extractList<Record<string, unknown>>(
        (await admin.client.listAdminRegions()).body,
        'regions',
        'items',
      );
      const capitalReg = adminRegions.find(
        (r) => String(r.code ?? '') === 'CAPITAL',
      );
      expect(capitalReg).toBeDefined();
      assertErrorEnvelope(
        await admin.client.deleteAdminRegion(extractId(capitalReg!)),
        409,
        'T4-12 active region delete blocked 409',
      );

      // (b) Admin Partner Approvals displays seeded partner_pending@demo.kr (READ-ONLY — NEVER MUTATE!)
      const partnerApprovals = page.getByTestId(TEST_IDS.adminPartnerApprovals);
      if (!(await partnerApprovals.isVisible().catch(() => false))) {
        const tab = page
          .getByRole('tab', { name: /승인|파트너/i })
          .or(page.getByRole('button', { name: /승인|파트너/i }))
          .first();
        if (await tab.isVisible().catch(() => false)) {
          await tab.click();
        }
      }
      await expect(partnerApprovals).toBeVisible();
      await expect(partnerApprovals).toContainText(
        DEMO_ACCOUNTS.partnerPending.email,
      );

      // (c) Last-Admin self-demotion guard -> strict 400
      const adminUsers = extractList<Record<string, unknown>>(
        (await admin.client.listAdminUsers()).body,
        'users',
        'items',
      );
      const adminsList = adminUsers.filter(
        (u) => String(u.role ?? '') === 'ADMIN',
      );
      expect(adminsList.length).toBeGreaterThanOrEqual(1);
      if (adminsList.length === 1) {
        assertErrorEnvelope(
          await admin.client.updateUserRole(extractId(adminsList[0]), 'PLANNER'),
          400,
          'T4-12 last admin self-demotion guard',
        );
      }

      // (d) CS Ticket panel shows ticket -> Admin resolves -> Planner 1 sees RESOLVED + exact reply
      const csPanel = page.getByTestId(TEST_IDS.adminCsTickets);
      if (!(await csPanel.isVisible().catch(() => false))) {
        const tab = page
          .getByRole('tab', { name: /CS|문의|고객/i })
          .or(page.getByRole('button', { name: /CS|문의|고객/i }))
          .first();
        if (await tab.isVisible().catch(() => false)) {
          await tab.click();
        }
      }
      await expect(csPanel).toBeVisible();
      await expect(csPanel).toContainText(ticketSubject);

      const adminReply = '영수증 재발급이 완료되었습니다.';
      expectStatus(
        await admin.client.resolveCsTicket(ticketId, {
          status: 'RESOLVED',
          adminReply,
        }),
        200,
        'T4-12 resolve CS ticket',
      );

      const p1Tickets = extractList<Record<string, unknown>>(
        (await p1.client.listCsTickets()).body,
        'tickets',
        'items',
      );
      const resolvedTicket = p1Tickets.find((t) => extractId(t) === ticketId);
      expect(resolvedTicket).toBeDefined();
      expect(resolvedTicket!.status).toBe('RESOLVED');
      expect(JSON.stringify(resolvedTicket)).toContain(adminReply);

      await assertNoPageHorizontalOverflow(page);
      expect(pageErrors).toEqual([]);
    } finally {
      await Promise.all(clients.map((c) => c.dispose()));
    }
  });
});
