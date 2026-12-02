import { expect, test } from '@playwright/test';
import {
  assertErrorEnvelope,
  createAnonymousClient,
  expectStatus,
  extractId,
  extractList,
  findCheongjuVenue,
  loginAs,
} from '../helpers/api';
import { DEMO_ACCOUNTS } from '../helpers/constants';
import { uniqueTag } from '../helpers/slotAllocator';

test.describe('Tier 2 Boundaries — Admin Master Data, RBAC & CS Governance (F-21, F-22)', () => {
  test('T2-F21-01: DELETE /api/admin/regions/:id returns strict 409 when active venues reference the region', async () => {
    const { client: admin } = await loginAs('admin');
    const anon = await createAnonymousClient();
    try {
      const listRes = await admin.listAdminRegions();
      expectStatus(listRes, 200, 'T2-F21-01 list admin regions');
      const regions = extractList(listRes.body, 'regions', 'items');
      const capital = regions.find(
        (r) => String(r.code ?? r.regionCode) === 'CAPITAL',
      );
      expect(capital).toBeDefined();
      const capitalId = extractId(capital!);

      const delRes = await admin.deleteAdminRegion(capitalId);
      assertErrorEnvelope(
        delRes,
        409,
        'T2-F21-01 delete active CAPITAL region guard',
      );

      // Confirm CAPITAL remains intact in public GET /api/regions
      const pubRes = await anon.getRegions();
      expectStatus(pubRes, 200, 'T2-F21-01 verify CAPITAL still present');
      const pubCodes = extractList(pubRes.body, 'regions').map((r) =>
        String(r.code ?? r.regionCode),
      );
      expect(pubCodes).toContain('CAPITAL');
    } finally {
      await admin.dispose();
      await anon.dispose();
    }
  });

  test('T2-F21-02: POST /api/admin/regions rejects duplicate region code CAPITAL and empty nameKo', async () => {
    const { client: admin } = await loginAs('admin');
    try {
      const dupRes = await admin.createAdminRegion({
        code: 'CAPITAL',
        nameKo: '중복수도권',
        nameEn: 'Duplicate Capital',
        displayOrder: 50,
      });
      assertErrorEnvelope(
        dupRes,
        [400, 409, 422],
        'T2-F21-02 duplicate region code CAPITAL',
      );

      const emptyNameRes = await admin.createAdminRegion({
        code: `EMPTY_NAME_${Date.now().toString(36).toUpperCase()}`,
        nameKo: '',
        nameEn: 'Empty Name',
        displayOrder: 51,
      });
      assertErrorEnvelope(
        emptyNameRes,
        [400, 422],
        'T2-F21-02 empty region nameKo',
      );
    } finally {
      await admin.dispose();
    }
  });

  test('T2-F21-03: PATCH /api/admin/partners/:id/approval rejects invalid status enum and missing partner ID (404)', async () => {
    const { client: admin } = await loginAs('admin');
    try {
      const partnersRes = await admin.listAdminPartners();
      expectStatus(partnersRes, 200, 'T2-F21-03 list partners');
      const partners = extractList(partnersRes.body, 'partners', 'users', 'items');
      expect(partners.length).toBeGreaterThan(0);
      const partnerId = extractId(partners[0]);

      assertErrorEnvelope(
        await admin.approvePartner(partnerId, { status: 'INVALID' }),
        [400, 422],
        'T2-F21-03 invalid partner approval enum',
      );

      assertErrorEnvelope(
        await admin.approvePartner('nonexistent-partner-999999', {
          status: 'APPROVED',
        }),
        404,
        'T2-F21-03 nonexistent partner ID',
      );
    } finally {
      await admin.dispose();
    }
  });

  test('T2-F21-04: PATCH /api/admin/venues/:id/approval rejects invalid status DELETED and missing venue ID (404)', async () => {
    const { client: admin } = await loginAs('admin');
    try {
      const cheongju = await findCheongjuVenue(admin);
      const venueId = extractId(cheongju);

      assertErrorEnvelope(
        await admin.approveVenue(venueId, { status: 'DELETED' }),
        [400, 422],
        'T2-F21-04 invalid venue approval status=DELETED',
      );

      assertErrorEnvelope(
        await admin.approveVenue('nonexistent-venue-999999', {
          status: 'APPROVED',
        }),
        404,
        'T2-F21-04 nonexistent venue ID',
      );
    } finally {
      await admin.dispose();
    }
  });

  test('T2-F21-05: Admin master data endpoints reject anonymous (401) and planner/partner roles (403)', async () => {
    const anon = await createAnonymousClient();
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');

    try {
      const sampleRegion = {
        code: `UNAUTH_ZONE_${Date.now().toString(36).toUpperCase()}`,
        nameKo: '무단권역',
      };

      // Anonymous -> strict 401
      assertErrorEnvelope(await anon.listAdminRegions(), 401, 'T2-F21-05 anon GET regions');
      assertErrorEnvelope(await anon.createAdminRegion(sampleRegion), 401, 'T2-F21-05 anon POST regions');
      assertErrorEnvelope(await anon.listAdminPartners(), 401, 'T2-F21-05 anon GET partners');
      assertErrorEnvelope(await anon.listAdminVenues(), 401, 'T2-F21-05 anon GET venues');

      // Planner -> strict 403
      assertErrorEnvelope(await planner1.listAdminRegions(), 403, 'T2-F21-05 planner GET regions');
      assertErrorEnvelope(await planner1.createAdminRegion(sampleRegion), 403, 'T2-F21-05 planner POST regions');
      assertErrorEnvelope(await planner1.listAdminPartners(), 403, 'T2-F21-05 planner GET partners');
      assertErrorEnvelope(await planner1.listAdminVenues(), 403, 'T2-F21-05 planner GET venues');

      // Partner -> strict 403
      assertErrorEnvelope(await partner1.listAdminRegions(), 403, 'T2-F21-05 partner GET regions');
      assertErrorEnvelope(await partner1.createAdminRegion(sampleRegion), 403, 'T2-F21-05 partner POST regions');
      assertErrorEnvelope(await partner1.listAdminPartners(), 403, 'T2-F21-05 partner GET partners');
      assertErrorEnvelope(await partner1.listAdminVenues(), 403, 'T2-F21-05 partner GET venues');
    } finally {
      await anon.dispose();
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F22-01: demoting the last ADMIN to PLANNER returns strict 400 and keeps role ADMIN', async () => {
    const { client: admin } = await loginAs('admin');
    try {
      const meRes = await admin.me();
      expectStatus(meRes, 200, 'T2-F22-01 admin /me');
      const adminUser = (meRes.body.user ?? meRes.body) as Record<string, unknown>;
      const ownAdminId = extractId(adminUser);

      const demoteRes = await admin.updateUserRole(ownAdminId, 'PLANNER');
      assertErrorEnvelope(
        demoteRes,
        400,
        'T2-F22-01 last-admin self-demotion guard',
      );

      const meAfter = await admin.me();
      expectStatus(meAfter, 200, 'T2-F22-01 admin /me after guard');
      const userAfter = (meAfter.body.user ?? meAfter.body) as Record<
        string,
        unknown
      >;
      expect(userAfter.role).toBe('ADMIN');
    } finally {
      await admin.dispose();
    }
  });

  test('T2-F22-02: PATCH /api/admin/users/:id/role rejects invalid role SUPERADMIN and missing user ID (404)', async () => {
    const { client: admin } = await loginAs('admin');
    try {
      const usersRes = await admin.listAdminUsers();
      expectStatus(usersRes, 200, 'T2-F22-02 list admin users');
      const users = extractList(usersRes.body, 'users', 'items');
      const planner = users.find((u) => u.email === DEMO_ACCOUNTS.planner1.email);
      expect(planner).toBeDefined();
      const plannerId = extractId(planner!);

      assertErrorEnvelope(
        await admin.updateUserRole(plannerId, 'SUPERADMIN'),
        [400, 422],
        'T2-F22-02 invalid role=SUPERADMIN',
      );

      assertErrorEnvelope(
        await admin.updateUserRole('nonexistent-user-999999', 'PLANNER'),
        404,
        'T2-F22-02 nonexistent user ID',
      );
    } finally {
      await admin.dispose();
    }
  });

  test('T2-F22-03: CS ticket endpoints reject empty ticket fields and invalid admin resolution status', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: admin } = await loginAs('admin');
    try {
      assertErrorEnvelope(
        await planner1.createCsTicket({ subject: '', body: '' }),
        [400, 422],
        'T2-F22-03 empty CS ticket subject/body',
      );

      const validTicket = await planner1.createCsTicket({
        subject: `상태검증문의_${uniqueTag('t2f2203')}`,
        body: '유효한 CS 문의 본문입니다.',
      });
      expectStatus(validTicket, [200, 201], 'T2-F22-03 create valid ticket');
      const ticketId = extractId(validTicket.body);

      assertErrorEnvelope(
        await admin.resolveCsTicket(ticketId, {
          status: 'UNKNOWN_STATUS',
          adminReply: '잘못된 상태 코드',
        }),
        [400, 422],
        'T2-F22-03 invalid CS resolution status',
      );
    } finally {
      await planner1.dispose();
      await admin.dispose();
    }
  });

  test('T2-F22-04: Admin users, analytics, and CS resolution reject anonymous (401) and non-admin roles (403)', async () => {
    const anon = await createAnonymousClient();
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner1 } = await loginAs('partner1');

    try {
      const ticketRes = await planner1.createCsTicket({
        subject: `권한검증문의_${uniqueTag('t2f2204')}`,
        body: '비관리자 해결 시도 방지 테스트',
      });
      expectStatus(ticketRes, [200, 201], 'T2-F22-04 create ticket');
      const ticketId = extractId(ticketRes.body);

      // Anonymous -> 401
      assertErrorEnvelope(await anon.listAdminUsers(), 401, 'T2-F22-04 anon users');
      assertErrorEnvelope(await anon.getAdminAnalytics(), 401, 'T2-F22-04 anon analytics');
      assertErrorEnvelope(
        await anon.resolveCsTicket(ticketId, { status: 'RESOLVED', adminReply: 'no' }),
        401,
        'T2-F22-04 anon resolve CS',
      );

      // Planner -> 403
      assertErrorEnvelope(await planner1.listAdminUsers(), 403, 'T2-F22-04 planner users');
      assertErrorEnvelope(await planner1.getAdminAnalytics(), 403, 'T2-F22-04 planner analytics');
      assertErrorEnvelope(
        await planner1.resolveCsTicket(ticketId, { status: 'RESOLVED', adminReply: 'no' }),
        403,
        'T2-F22-04 planner resolve CS',
      );

      // Partner -> 403
      assertErrorEnvelope(await partner1.listAdminUsers(), 403, 'T2-F22-04 partner users');
      assertErrorEnvelope(await partner1.getAdminAnalytics(), 403, 'T2-F22-04 partner analytics');
      assertErrorEnvelope(
        await partner1.resolveCsTicket(ticketId, { status: 'RESOLVED', adminReply: 'no' }),
        403,
        'T2-F22-04 partner resolve CS',
      );
    } finally {
      await anon.dispose();
      await planner1.dispose();
      await partner1.dispose();
    }
  });

  test('T2-F22-05: EC-18 planner2 GET /api/cs-tickets never exposes CS tickets created by planner1', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: planner2 } = await loginAs('planner2');

    try {
      const secretSubject = `PRIVATE_CS_P1_XYZ_${uniqueTag('t2f2205')}`;
      const createRes = await planner1.createCsTicket({
        subject: secretSubject,
        body: '기획자 1 전용 비공개 문의 내용',
      });
      expectStatus(createRes, [200, 201], 'T2-F22-05 planner1 create private CS ticket');
      const ticketId = extractId(createRes.body);

      const p2ListRes = await planner2.listCsTickets();
      expectStatus(p2ListRes, 200, 'T2-F22-05 planner2 list CS tickets');
      expect(JSON.stringify(p2ListRes.body)).not.toContain(secretSubject);

      const p2Tickets = extractList(p2ListRes.body, 'tickets', 'items');
      const leaked = p2Tickets.filter((t) => extractId(t) === ticketId);
      expect(leaked).toHaveLength(0);
    } finally {
      await planner1.dispose();
      await planner2.dispose();
    }
  });
});
