import { expect, test } from '@playwright/test';
import {
  createAnonymousClient,
  createApprovedTestVenue,
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  extractQueueNumber,
  extractVenue,
  findCheongjuVenue,
  loginAs,
  registerFreshUser,
} from '../helpers/api';
import {
  DEMO_ACCOUNTS,
  REGION_CODES,
  type DemoRoleKey,
} from '../helpers/constants';
import {
  buildAppendix1VenuePayload,
  submitCompleteBooking,
} from '../helpers/fixtures';
import {
  allocateDate,
  allocateWeekWindow,
  uniqueTag,
} from '../helpers/slotAllocator';

test.describe('Tier 1 — F-21 Admin Master, F-22 RBAC/KPIs/CS, F-23 Auth/Crypto & F-24 Cache/Concurrency', () => {
  test('T1-F21-01: Admin regions full CRUD lifecycle on ephemeral custom zone with clean DELETE when 0 venues reference it', async () => {
    const admin = await loginAs('admin');
    let regionId: string | null = null;
    try {
      const code = `TEST_ZONE_${Date.now()}`;
      const createRes = await admin.client.createAdminRegion({
        code,
        nameKo: '테스트임시권역',
        nameEn: 'Test Temp Zone',
        displayOrder: 99,
      });
      expectStatus(createRes, [200, 201], 'T1-F21-01:createRegion');
      regionId = extractId(createRes.body);

      const listRes = await admin.client.listAdminRegions();
      expectStatus(listRes, 200, 'T1-F21-01:listRegions');
      const regions = extractList(listRes.body, 'regions', 'items');
      expect(regions.some((r) => extractId(r) === regionId)).toBe(true);

      const updateRes = await admin.client.updateAdminRegion(regionId, {
        nameKo: '테스트수정권역',
        nameEn: 'Updated Temp Zone',
      });
      expectStatus(updateRes, 200, 'T1-F21-01:updateRegion');

      const afterUpdate = extractList(
        (await admin.client.listAdminRegions()).body,
        'regions',
        'items',
      ).find((r) => extractId(r) === regionId);
      expect(String(afterUpdate?.nameKo ?? afterUpdate?.name_ko)).toBe(
        '테스트수정권역',
      );

      const delRes = await admin.client.deleteAdminRegion(regionId);
      expectStatus(delRes, 200, 'T1-F21-01:deleteRegion');
      regionId = null;
    } finally {
      if (regionId) {
        await admin.client.deleteAdminRegion(regionId).catch(() => undefined);
      }
      await admin.client.dispose();
    }
  });

  test('T1-F21-02: Newly registered PARTNER starts PENDING, appears in admin approval queue, and becomes APPROVED', async () => {
    const freshPartner = await registerFreshUser({
      role: 'PARTNER',
      prefix: 't1_f21_02',
    });
    const admin = await loginAs('admin');
    try {
      const partnerId = extractId(freshPartner.user);
      expect(
        String(
          freshPartner.user.partnerApprovalStatus ??
            freshPartner.user.partner_approval_status,
        ),
      ).toBe('PENDING');

      const queueRes = await admin.client.listAdminPartners();
      expectStatus(queueRes, 200, 'T1-F21-02:listPartners');
      const partners = extractList(queueRes.body, 'partners', 'users', 'items');
      expect(partners.some((p) => extractId(p) === partnerId)).toBe(true);

      const approveRes = await admin.client.approvePartner(partnerId, {
        status: 'APPROVED',
      });
      expectStatus(approveRes, 200, 'T1-F21-02:approvePartner');

      const meRes = await freshPartner.client.me();
      expectStatus(meRes, 200, 'T1-F21-02:meAfterApproval');
      const user = (meRes.body.user ?? meRes.body) as Record<string, unknown>;
      expect(
        String(user.partnerApprovalStatus ?? user.partner_approval_status),
      ).toBe('APPROVED');
    } finally {
      await freshPartner.client.dispose();
      await admin.client.dispose();
    }
  });

  test('T1-F21-03: Newly created partner venue stays hidden until Admin approves, then immediately appears in search and map', async () => {
    const partner1 = await loginAs('partner1');
    const admin = await loginAs('admin');
    const anon = await createAnonymousClient();
    try {
      const uniqueName = `입점승인테스트홀_${uniqueTag('t1-f21-03')}`;
      const createRes = await partner1.client.createPartnerVenue(
        buildAppendix1VenuePayload({ nameKo: uniqueName }),
      );
      expectStatus(createRes, 201, 'T1-F21-03:create');
      const venueId = extractId(createRes.body);

      const beforePublic = await anon.getVenues({ q: uniqueName });
      expectStatus(beforePublic, 200, 'T1-F21-03:beforePublic');
      expect(extractList(beforePublic.body, 'items').length).toBe(0);

      const adminList = await admin.client.listAdminVenues();
      expectStatus(adminList, 200, 'T1-F21-03:adminVenues');
      expect(
        extractList(adminList.body, 'venues', 'items').some(
          (v) => extractId(v) === venueId,
        ),
      ).toBe(true);

      expectStatus(
        await admin.client.approveVenue(venueId, { status: 'APPROVED' }),
        200,
        'T1-F21-03:approveVenue',
      );

      const afterPublic = await anon.getVenues({ q: uniqueName });
      expectStatus(afterPublic, 200, 'T1-F21-03:afterPublic');
      expect(
        extractList(afterPublic.body, 'items').some((v) => extractId(v) === venueId),
      ).toBe(true);

      const mapRes = await anon.getVenuesMap({ region: 'CHUNGCHEONG' });
      expectStatus(mapRes, 200, 'T1-F21-03:map');
      expect((mapRes.body.pins ?? []).some((p) => String(p.id) === venueId)).toBe(
        true,
      );
    } finally {
      await partner1.client.dispose();
      await admin.client.dispose();
      await anon.dispose();
    }
  });

  test('T1-F21-04: Suspending an approved venue hides it from public search and re-approving restores visibility', async () => {
    const partner1 = await loginAs('partner1');
    const admin = await loginAs('admin');
    const anon = await createAnonymousClient();
    try {
      const uniqueName = `정지복구홀_${uniqueTag('t1-f21-04')}`;
      const { venueId } = await createApprovedTestVenue(
        partner1.client,
        admin.client,
        { nameKo: uniqueName },
      );

      expectStatus(
        await admin.client.approveVenue(venueId, {
          status: 'SUSPENDED',
          reason: '시설 점검으로 일시 정지',
        }),
        200,
        'T1-F21-04:suspend',
      );

      const hiddenRes = await anon.getVenues({ q: uniqueName });
      expectStatus(hiddenRes, 200, 'T1-F21-04:searchWhileSuspended');
      expect(extractList(hiddenRes.body, 'items').length).toBe(0);

      expectStatus(
        await admin.client.approveVenue(venueId, { status: 'APPROVED' }),
        200,
        'T1-F21-04:reapprove',
      );

      const restoredRes = await anon.getVenues({ q: uniqueName });
      expectStatus(restoredRes, 200, 'T1-F21-04:searchAfterRestore');
      expect(
        extractList(restoredRes.body, 'items').some((v) => extractId(v) === venueId),
      ).toBe(true);
    } finally {
      await partner1.client.dispose();
      await admin.client.dispose();
      await anon.dispose();
    }
  });

  test('T1-F21-05: Admin PUT /api/admin/venues/:id updates master venue fields persistently', async () => {
    const partner1 = await loginAs('partner1');
    const admin = await loginAs('admin');
    try {
      const { venueId } = await createApprovedTestVenue(
        partner1.client,
        admin.client,
      );
      const updatedEn = `Admin Master Updated Hall ${uniqueTag('f21-05')}`;

      const updateRes = await admin.client.updateAdminVenue(venueId, {
        nameEn: updatedEn,
        parkingCapacity: 350,
      });
      expectStatus(updateRes, 200, 'T1-F21-05:updateAdminVenue');

      const detailRes = await admin.client.getVenue(venueId);
      expectStatus(detailRes, 200, 'T1-F21-05:getVenue');
      const venue = extractVenue(detailRes.body);
      expect(String(venue.nameEn ?? venue.name_en)).toBe(updatedEn);
      expect(Number(venue.parkingCapacity ?? venue.parking_capacity)).toBe(350);
    } finally {
      await partner1.client.dispose();
      await admin.client.dispose();
    }
  });

  test('T1-F22-01: GET /api/admin/users lists all 3 roles and all 6 demo emails with zero password/hash exposure', async () => {
    const admin = await loginAs('admin');
    try {
      const res = await admin.client.listAdminUsers();
      expectStatus(res, 200, 'T1-F22-01:listUsers');
      const users = extractList(res.body, 'users', 'items');

      const emails = new Set(users.map((u) => String(u.email ?? '')));
      const roles = new Set(users.map((u) => String(u.role ?? '')));

      for (const account of Object.values(DEMO_ACCOUNTS)) {
        expect(emails.has(account.email), `Missing demo user ${account.email}`).toBe(
          true,
        );
      }
      expect(roles.has('PLANNER')).toBe(true);
      expect(roles.has('PARTNER')).toBe(true);
      expect(roles.has('ADMIN')).toBe(true);

      for (const u of users) {
        expect(u.password).toBeUndefined();
        expect(u.passwordHash).toBeUndefined();
        expect(u.password_hash).toBeUndefined();
      }
    } finally {
      await admin.client.dispose();
    }
  });

  test('T1-F22-02: Admin updates ephemeral user role PLANNER -> PARTNER -> PLANNER cleanly', async () => {
    const fresh = await registerFreshUser({
      role: 'PLANNER',
      prefix: 't1_f22_02',
    });
    const admin = await loginAs('admin');
    const verifier = await createAnonymousClient();
    try {
      const userId = extractId(fresh.user);

      expectStatus(
        await admin.client.updateUserRole(userId, 'PARTNER'),
        200,
        'T1-F22-02:toPartner',
      );
      const login1 = await verifier.login(fresh.email, fresh.password);
      expectStatus(login1, 200, 'T1-F22-02:loginAsPartner');
      expect(String(login1.body.user?.role)).toBe('PARTNER');

      expectStatus(
        await admin.client.updateUserRole(userId, 'PLANNER'),
        200,
        'T1-F22-02:revertPlanner',
      );
      const login2 = await verifier.login(fresh.email, fresh.password);
      expectStatus(login2, 200, 'T1-F22-02:loginAsPlanner');
      expect(String(login2.body.user?.role)).toBe('PLANNER');
    } finally {
      await fresh.client.dispose();
      await admin.client.dispose();
      await verifier.dispose();
    }
  });

  test('T1-F22-03: GET /api/admin/analytics returns nationwide KPIs across all 5 macro-regions with non-negative totals', async () => {
    const admin = await loginAs('admin');
    try {
      const res = await admin.client.getAdminAnalytics();
      expectStatus(res, 200, 'T1-F22-03:adminAnalytics');

      const serialized = JSON.stringify(res.body);
      for (const code of REGION_CODES) {
        expect(
          serialized.includes(code),
          `Admin analytics missing macro-region ${code}`,
        ).toBe(true);
      }

      const body = res.body as Record<string, unknown>;
      const totals = (body.totals ?? body.summary ?? body) as Record<
        string,
        unknown
      >;
      const numericVals = Object.values(totals).filter(
        (v): v is number => typeof v === 'number',
      );
      expect(numericVals.length).toBeGreaterThanOrEqual(2);
      for (const n of numericVals) {
        expect(Number.isFinite(n)).toBe(true);
        expect(n).toBeGreaterThanOrEqual(0);
      }
    } finally {
      await admin.client.dispose();
    }
  });

  test('T1-F22-04: Authenticated planner creates CS ticket (status OPEN) and sees it in GET /api/cs-tickets', async () => {
    const planner = await loginAs('planner1');
    try {
      const subject = `대관 결제 영수증 문의_${uniqueTag('t1-f22-04')}`;
      const body = '현금영수증 발급 절차를 문의드립니다.';

      const createRes = await planner.client.createCsTicket({
        subject,
        body,
        category: 'PAYMENT',
      });
      expectStatus(createRes, 201, 'T1-F22-04:createTicket');
      const ticketId = extractId(createRes.body);
      const createdTicket = (createRes.body.ticket ?? createRes.body) as Record<
        string,
        unknown
      >;
      expect(String(createdTicket.status)).toBe('OPEN');

      const listRes = await planner.client.listCsTickets();
      expectStatus(listRes, 200, 'T1-F22-04:listTickets');
      const tickets = extractList(listRes.body, 'tickets', 'items');
      const found = tickets.find((t) => extractId(t) === ticketId);
      expect(found).toBeDefined();
      expect(String(found?.subject)).toBe(subject);
    } finally {
      await planner.client.dispose();
    }
  });

  test('T1-F22-05: Admin resolves planner CS ticket and planner observes RESOLVED status with exact adminReply', async () => {
    const planner = await loginAs('planner1');
    const admin = await loginAs('admin');
    try {
      const subject = `CS처리확인_${uniqueTag('t1-f22-05')}`;
      const createRes = await planner.client.createCsTicket({
        subject,
        body: '공연장 주차 지원 여부 확인 부탁드립니다.',
      });
      expectStatus(createRes, 201, 'T1-F22-05:create');
      const ticketId = extractId(createRes.body);

      const adminList = extractList(
        (await admin.client.listCsTickets()).body,
        'tickets',
        'items',
      );
      expect(adminList.some((t) => extractId(t) === ticketId)).toBe(true);

      const reply = '처리 완료되었습니다. 공연 당일 대형 화물차 2대 무료 주차 가능합니다.';
      const resolveRes = await admin.client.resolveCsTicket(ticketId, {
        status: 'RESOLVED',
        adminReply: reply,
      });
      expectStatus(resolveRes, 200, 'T1-F22-05:resolve');

      const plannerList = extractList(
        (await planner.client.listCsTickets()).body,
        'tickets',
        'items',
      );
      const resolved = plannerList.find((t) => extractId(t) === ticketId);
      expect(resolved).toBeDefined();
      expect(String(resolved?.status)).toBe('RESOLVED');
      expect(
        String(resolved?.adminReply ?? resolved?.admin_reply ?? ''),
      ).toBe(reply);
    } finally {
      await planner.client.dispose();
      await admin.client.dispose();
    }
  });

  test('T1-F23-01: Registration sets HttpOnly auth_token cookie and transparently round-trips encrypted phone & businessRegNo', async () => {
    const anon = await createAnonymousClient();
    try {
      const email = `e2e_f23_01_${Date.now()}@test.kr`;
      const phone = '010-2468-1357';
      const businessRegNo = '220-81-62517';

      const regRes = await anon.register({
        email,
        password: 'StrongPassword123!',
        name: '암호화검증기획자',
        role: 'PLANNER',
        organization: '한국공연기획',
        phone,
        businessRegNo,
      });
      expectStatus(regRes, 201, 'T1-F23-01:register');
      expect(String(regRes.body.token ?? '').length).toBeGreaterThan(10);

      const setCookie = regRes.headers['set-cookie'] ?? '';
      expect(setCookie).toContain('auth_token=');
      expect(setCookie.toLowerCase()).toContain('httponly');

      const meRes = await anon.me();
      expectStatus(meRes, 200, 'T1-F23-01:me');
      const user = (meRes.body.user ?? meRes.body) as Record<string, unknown>;
      expect(String(user.phone ?? '')).toBe(phone);
      expect(String(user.businessRegNo ?? user.business_reg_no ?? '')).toBe(
        businessRegNo,
      );
    } finally {
      await anon.dispose();
    }
  });

  test('T1-F23-02: Both HTTP-only cookie transport AND cookie-less Authorization: Bearer header independently authenticate /api/auth/me', async () => {
    const cookieSession = await loginAs('planner1', { authMode: 'cookie' });
    const bearerSession = await loginAs('planner1', { authMode: 'bearer' });
    try {
      const cookieMe = await cookieSession.client.me();
      expectStatus(cookieMe, 200, 'T1-F23-02:cookieMe');
      expect(String(cookieMe.body.user?.email)).toBe('planner1@demo.kr');

      const bearerMe = await bearerSession.client.me();
      expectStatus(bearerMe, 200, 'T1-F23-02:bearerMe');
      expect(String(bearerMe.body.user?.email)).toBe('planner1@demo.kr');
    } finally {
      await cookieSession.client.dispose();
      await bearerSession.client.dispose();
    }
  });

  test('T1-F23-03: POST /api/auth/logout clears auth_token cookie so subsequent /api/auth/me returns 401', async () => {
    const session = await loginAs('planner1', { authMode: 'cookie' });
    try {
      expectStatus(await session.client.me(), 200, 'T1-F23-03:meBeforeLogout');

      const logoutRes = await session.client.logout();
      expectStatus(logoutRes, 200, 'T1-F23-03:logout');
      expect(logoutRes.body.ok).toBe(true);

      const meAfter = await session.client.me();
      expectStatus(meAfter, 401, 'T1-F23-03:meAfterLogout');
    } finally {
      await session.client.dispose();
    }
  });

  test('T1-F23-04: All 6 seeded demo accounts authenticate with Demo1234! returning exact roles and partnerApprovalStatus', async () => {
    const roleKeys: DemoRoleKey[] = [
      'planner1',
      'planner2',
      'partner1',
      'partner2',
      'partnerPending',
      'admin',
    ];
    for (const key of roleKeys) {
      const spec = DEMO_ACCOUNTS[key];
      const session = await loginAs(key);
      try {
        expect(String(session.user.email)).toBe(spec.email);
        expect(String(session.user.role)).toBe(spec.role);
        if ('partnerApprovalStatus' in spec) {
          expect(
            String(
              session.user.partnerApprovalStatus ??
                session.user.partner_approval_status,
            ),
          ).toBe(spec.partnerApprovalStatus);
        }
      } finally {
        await session.client.dispose();
      }
    }
  });

  test('T1-F23-05: Authorized booking detail and profile responses decrypt organizerContact cleanly without leaking ciphertext or passwordHash', async () => {
    const planner = await loginAs('planner1');
    const partner = await loginAs('partner1');
    try {
      const cheongju = await findCheongjuVenue(planner.client);
      const date = allocateDate('T1', 65, 'WEEKDAY');
      const contact = '010-5555-7777';

      const created = await submitCompleteBooking(planner.client, {
        venueId: extractId(cheongju),
        slotDate: date,
        timeSlot: 'AFTERNOON',
        organizerContact: contact,
      });
      expectStatus(created, 201, 'T1-F23-05:create');
      const bookingId = extractId(created.body);

      const det = await partner.client.getBooking(bookingId);
      expectStatus(det, 200, 'T1-F23-05:partnerGetBooking');
      const booking = extractBooking(det.body);
      expect(
        String(booking.organizerContact ?? booking.organizer_contact),
      ).toBe(contact);

      const meRes = await planner.client.me();
      expectStatus(meRes, 200, 'T1-F23-05:me');
      const userObj = (meRes.body.user ?? meRes.body) as Record<string, unknown>;
      expect(userObj.passwordHash).toBeUndefined();
      expect(userObj.password_hash).toBeUndefined();
      expect(JSON.stringify(booking)).not.toContain('passwordHash');
    } finally {
      await planner.client.dispose();
      await partner.client.dispose();
    }
  });

  test('T1-F24-01: GET /api/health returns 200 with status=ok, db=ok, and valid ISO timestamp', async () => {
    const anon = await createAnonymousClient();
    try {
      const res = await anon.getHealth();
      expectStatus(res, 200, 'T1-F24-01:health');
      expect(res.body.status).toBe('ok');
      expect(res.body.db).toBe('ok');
      expect(Number.isNaN(Date.parse(String(res.body.timestamp ?? '')))).toBe(
        false,
      );
    } finally {
      await anon.dispose();
    }
  });

  test('T1-F24-02: Repeated read-only map and availability queries return identical deterministic JSON under 1000ms', async () => {
    const anon = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(anon);
      const cheongjuId = extractId(cheongju);
      const win = allocateWeekWindow('T1', 3);
      const month = win.startDate.slice(0, 7);

      const map1 = await anon.getVenuesMap({ month });
      expectStatus(map1, 200, 'T1-F24-02:map1');

      const tMapStart = Date.now();
      const map2 = await anon.getVenuesMap({ month });
      const map3 = await anon.getVenuesMap({ month });
      const mapElapsed = Date.now() - tMapStart;
      expectStatus(map2, 200, 'T1-F24-02:map2');
      expectStatus(map3, 200, 'T1-F24-02:map3');
      expect(map2.body).toEqual(map1.body);
      expect(map3.body).toEqual(map1.body);
      expect(mapElapsed).toBeLessThan(1000);

      const av1 = await anon.getVenueAvailability(
        cheongjuId,
        win.startDate,
        win.endDate,
      );
      expectStatus(av1, 200, 'T1-F24-02:av1');

      const tAvStart = Date.now();
      const av2 = await anon.getVenueAvailability(
        cheongjuId,
        win.startDate,
        win.endDate,
      );
      const av3 = await anon.getVenueAvailability(
        cheongjuId,
        win.startDate,
        win.endDate,
      );
      const avElapsed = Date.now() - tAvStart;
      expectStatus(av2, 200, 'T1-F24-02:av2');
      expectStatus(av3, 200, 'T1-F24-02:av3');
      expect(av2.body).toEqual(av1.body);
      expect(av3.body).toEqual(av1.body);
      expect(avElapsed).toBeLessThan(1000);
    } finally {
      await anon.dispose();
    }
  });

  test('T1-F24-03: Booking write immediately invalidates primed availability cache (AVAILABLE -> PENDING, queueCount=1)', async () => {
    const planner = await loginAs('planner1');
    const anon = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(anon);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 66, 'WEEKDAY');

      const primed = await anon.getVenueAvailability(venueId, date, date);
      expectStatus(primed, 200, 'T1-F24-03:prime');
      expect(primed.body.days[0]?.slots.MORNING.status).toBe('AVAILABLE');

      const bookRes = await submitCompleteBooking(planner.client, {
        venueId,
        slotDate: date,
        timeSlot: 'MORNING',
      });
      expectStatus(bookRes, 201, 'T1-F24-03:book');

      const immediateAfter = await anon.getVenueAvailability(venueId, date, date);
      expectStatus(immediateAfter, 200, 'T1-F24-03:after');
      expect(immediateAfter.body.days[0]?.slots.MORNING.status).toBe('PENDING');
      expect(immediateAfter.body.days[0]?.slots.MORNING.queueCount).toBe(1);
    } finally {
      await planner.client.dispose();
      await anon.dispose();
    }
  });

  test('T1-F24-04: Partner schedule block immediately invalidates primed map cache (monthlyAvailableDays decrements by 1)', async () => {
    const partner1 = await loginAs('partner1');
    const anon = await createAnonymousClient();
    const date = allocateDate('T1', 67, 'WEEKDAY');
    const month = date.slice(0, 7);
    let venueId = '';
    let blocked = false;
    try {
      const cheongju = await findCheongjuVenue(anon);
      venueId = extractId(cheongju);

      const primedMap = await anon.getVenuesMap({ region: 'CHUNGCHEONG', month });
      expectStatus(primedMap, 200, 'T1-F24-04:primeMap');
      const beforePin = (primedMap.body.pins ?? []).find(
        (p) => String(p.id) === venueId,
      )!;
      const beforeDays = Number(
        beforePin.monthlyAvailableDays ?? beforePin.monthly_available_days,
      );

      expectStatus(
        await partner1.client.updateVenueSchedule(venueId, {
          date,
          timeSlot: 'FULL_DAY',
          blockType: 'HOUSE_EVENT',
          title: '맵캐시무효화검증',
        }),
        200,
        'T1-F24-04:blockFullDay',
      );
      blocked = true;

      const afterMap = await anon.getVenuesMap({ region: 'CHUNGCHEONG', month });
      expectStatus(afterMap, 200, 'T1-F24-04:afterMap');
      const afterPin = (afterMap.body.pins ?? []).find(
        (p) => String(p.id) === venueId,
      )!;
      const afterDays = Number(
        afterPin.monthlyAvailableDays ?? afterPin.monthly_available_days,
      );
      expect(afterDays).toBe(beforeDays - 1);
    } finally {
      if (blocked && venueId) {
        await partner1.client
          .updateVenueSchedule(venueId, {
            date,
            timeSlot: 'FULL_DAY',
            blockType: 'OPEN',
          })
          .catch(() => undefined);
      }
      await partner1.client.dispose();
      await anon.dispose();
    }
  });

  test('T1-F24-05: Concurrent Promise.all booking submissions on same slot yield exact monotonic queueNumbers [1, 2] with zero lock errors', async () => {
    const planner1 = await loginAs('planner1');
    const planner2 = await loginAs('planner2');
    try {
      const cheongju = await findCheongjuVenue(planner1.client);
      const venueId = extractId(cheongju);
      const date = allocateDate('T1', 68, 'WEEKDAY');

      const [r1, r2] = await Promise.all([
        submitCompleteBooking(planner1.client, {
          venueId,
          slotDate: date,
          timeSlot: 'AFTERNOON',
        }),
        submitCompleteBooking(planner2.client, {
          venueId,
          slotDate: date,
          timeSlot: 'AFTERNOON',
        }),
      ]);

      expectStatus(r1, 201, 'T1-F24-05:concurrent1');
      expectStatus(r2, 201, 'T1-F24-05:concurrent2');

      const sortedQueues = [
        extractQueueNumber(r1.body),
        extractQueueNumber(r2.body),
      ].sort((a, b) => a - b);
      expect(sortedQueues).toEqual([1, 2]);

      const avail = await planner1.client.getVenueAvailability(venueId, date, date);
      expectStatus(avail, 200, 'T1-F24-05:availability');
      expect(avail.body.days[0]?.slots.AFTERNOON.status).toBe('PENDING');
      expect(avail.body.days[0]?.slots.AFTERNOON.queueCount).toBe(2);
    } finally {
      await planner1.client.dispose();
      await planner2.client.dispose();
    }
  });
});
