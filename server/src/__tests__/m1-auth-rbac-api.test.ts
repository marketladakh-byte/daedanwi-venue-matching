import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type AppContext } from '../app.js';
import { closeDatabase, createDatabase } from '../db/connection.js';
import { seedDatabase } from '../db/seed.js';
import {
  AppError,
  conflict,
  errorHandler,
  unprocessable,
} from '../middleware/errorHandler.js';
import {
  assertBookingAccess,
  assertSelfOrAdmin,
  assertVenueOwnerOrAdmin,
  requireApprovedPartner,
  requireRole,
} from '../middleware/rbac.js';

describe('Auth, JWT, RBAC & Uniform Error Handler API integration', () => {
  const contexts: AppContext[] = [];

  function bootSeededApp(): AppContext {
    const db = createDatabase(':memory:');
    seedDatabase(db, { referenceDate: '2026-12-01' });
    const ctx = createApp({ db });
    contexts.push(ctx);
    return ctx;
  }

  afterEach(() => {
    while (contexts.length > 0) {
      const ctx = contexts.pop()!;
      closeDatabase(ctx.db);
    }
  });

  it('responds 200 on GET /api/health with security headers', async () => {
    const { app } = bootSeededApp();
    const res = await request(app).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.db).toBe('ok');
    expect(typeof res.body.timestamp).toBe('string');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('registers PLANNER and PARTNER accounts safely, blocks ADMIN escalation & duplicate emails', async () => {
    const { app, db } = bootSeededApp();

    // 1. Register PLANNER
    const plannerRes = await request(app).post('/api/auth/register').send({
      email: 'NewPlanner@Demo.kr',
      password: 'Password1!',
      name: '신규기획자',
      role: 'PLANNER',
      organization: '신규기획사',
      phone: '010-5555-6666',
      businessRegNo: '123-45-67890',
    });

    expect(plannerRes.status).toBe(201);
    expect(plannerRes.body.user.email).toBe('newplanner@demo.kr');
    expect(plannerRes.body.user.role).toBe('PLANNER');
    expect(plannerRes.body.user.partnerApprovalStatus).toBe('NONE');
    expect(plannerRes.body.user.phone).toBe('010-5555-6666');
    expect(plannerRes.body.user.businessRegNo).toBe('123-45-67890');
    expect(plannerRes.body.user.passwordHash).toBeUndefined();
    expect(plannerRes.body.user.password_hash).toBeUndefined();
    expect(plannerRes.body.user.phone_enc).toBeUndefined();
    expect(typeof plannerRes.body.token).toBe('string');
    const setCookie = plannerRes.headers['set-cookie'];
    expect(Array.isArray(setCookie) ? setCookie.join(';') : String(setCookie)).toContain(
      'auth_token=',
    );
    expect(Array.isArray(setCookie) ? setCookie.join(';') : String(setCookie)).toContain(
      'HttpOnly',
    );

    // Verify DB stores encrypted PII, never plaintext
    const rawUser = db
      .prepare<[string], { phone_enc: string; business_reg_no_enc: string }>(
        'SELECT phone_enc, business_reg_no_enc FROM users WHERE email = ?',
      )
      .get('newplanner@demo.kr');
    expect(rawUser!.phone_enc.startsWith('v1:')).toBe(true);
    expect(rawUser!.phone_enc).not.toContain('5555');
    expect(rawUser!.business_reg_no_enc.startsWith('v1:')).toBe(true);

    // 2. Register PARTNER -> starts PENDING
    const partnerRes = await request(app).post('/api/auth/register').send({
      email: 'newpartner@demo.kr',
      password: 'Password1!',
      name: '신규운영자',
      role: 'PARTNER',
      organization: '신규극장',
    });
    expect(partnerRes.status).toBe(201);
    expect(partnerRes.body.user.partnerApprovalStatus).toBe('PENDING');

    // 3. Register ADMIN -> 400 VALIDATION_ERROR
    const adminRes = await request(app).post('/api/auth/register').send({
      email: 'eviladmin@demo.kr',
      password: 'Password1!',
      name: '악성어드민',
      role: 'ADMIN',
    });
    expect(adminRes.status).toBe(400);
    expect(adminRes.body.error.code).toBe('VALIDATION_ERROR');

    // 4. Duplicate email -> 409 EMAIL_ALREADY_EXISTS
    const dupRes = await request(app).post('/api/auth/register').send({
      email: 'newplanner@demo.kr',
      password: 'Password1!',
      name: '중복',
      role: 'PLANNER',
    });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error.code).toBe('EMAIL_ALREADY_EXISTS');

    // 5. Weak password -> 400
    const weakRes = await request(app).post('/api/auth/register').send({
      email: 'weak@demo.kr',
      password: 'short',
      name: '약함',
      role: 'PLANNER',
    });
    expect(weakRes.status).toBe(400);
    expect(weakRes.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('logs in all 6 seeded demo accounts, authenticates /api/auth/me via cookie & Bearer, rejects invalid/deactivated tokens, and logs out', async () => {
    const { app, db, config } = bootSeededApp();

    const demoEmails = [
      'planner1@demo.kr',
      'planner2@demo.kr',
      'partner1@demo.kr',
      'partner2@demo.kr',
      'partner_pending@demo.kr',
      'admin@demo.kr',
    ];

    for (const email of demoEmails) {
      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email, password: 'Demo1234!' });
      expect(loginRes.status, `Login failed for ${email}`).toBe(200);
      expect(loginRes.body.user.email).toBe(email);
    }

    // Wrong password & unknown email return identical 401 INVALID_CREDENTIALS
    const badPw = await request(app)
      .post('/api/auth/login')
      .send({ email: 'planner1@demo.kr', password: 'WrongPassword1!' });
    expect(badPw.status).toBe(401);
    expect(badPw.body.error.code).toBe('INVALID_CREDENTIALS');

    const unknownUser = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@demo.kr', password: 'Demo1234!' });
    expect(unknownUser.status).toBe(401);
    expect(unknownUser.body.error.code).toBe('INVALID_CREDENTIALS');

    // Cookie & Bearer auth on /api/auth/me
    const agent = request.agent(app);
    const login = await agent
      .post('/api/auth/login')
      .send({ email: 'planner1@demo.kr', password: 'Demo1234!' });
    const token = login.body.token as string;

    const meCookie = await agent.get('/api/auth/me');
    expect(meCookie.status).toBe(200);
    expect(meCookie.body.user.email).toBe('planner1@demo.kr');

    const meBearer = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(meBearer.status).toBe(200);
    expect(meBearer.body.user.email).toBe('planner1@demo.kr');

    // No auth -> 401
    const noAuth = await request(app).get('/api/auth/me');
    expect(noAuth.status).toBe(401);
    expect(noAuth.body.error.code).toBe('UNAUTHORIZED');

    // Expired JWT -> 401 INVALID_TOKEN
    const expiredToken = jwt.sign(
      { sub: 1, email: 'planner1@demo.kr', role: 'PLANNER' },
      config.JWT_SECRET,
      { algorithm: 'HS256', expiresIn: -10 },
    );
    const expiredRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.error.code).toBe('INVALID_TOKEN');

    // Tampered JWT -> 401
    const tamperedRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}tamper`);
    expect(tamperedRes.status).toBe(401);

    // Deactivated user with otherwise valid JWT -> 401 ACCOUNT_INACTIVE immediately
    db.prepare('UPDATE users SET is_active = 0 WHERE id = 1').run();
    const deactivatedRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(deactivatedRes.status).toBe(401);
    expect(deactivatedRes.body.error.code).toBe('ACCOUNT_INACTIVE');

    // Logout clears cookie
    const logoutRes = await agent.post('/api/auth/logout');
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body).toEqual({ ok: true });
    const afterLogout = await agent.get('/api/auth/me');
    expect(afterLogout.status).toBe(401);
  });

  it('enforces requireRole, requireApprovedPartner, ownership helpers, and uniform error envelopes with zero stack/secret leaks', async () => {
    const ctx = bootSeededApp();

    // Mount dedicated RBAC & error-envelope test router on a fresh Express instance sharing ctx.authMiddleware
    const testApp = express();
    testApp.use(express.json());
    testApp.get(
      '/test/admin-only',
      ctx.authMiddleware.requireAuth,
      requireRole('ADMIN'),
      (_req, res) => res.json({ ok: true }),
    );
    testApp.get(
      '/test/approved-partner',
      ctx.authMiddleware.requireAuth,
      requireApprovedPartner,
      (_req, res) => res.json({ ok: true }),
    );
    testApp.get('/test/err-409', () => {
      throw conflict('슬롯이 이미 점유되었습니다.', 'SLOT_OCCUPIED');
    });
    testApp.get('/test/err-422', () => {
      throw unprocessable('필수 서류가 누락되었습니다.', 'MISSING_DOCS', ['SAFETY_PLAN']);
    });
    testApp.get('/test/err-500', () => {
      throw new Error('SECRET_SQL_LEAK: SELECT password_hash FROM users');
    });
    testApp.use(errorHandler);

    const loginToken = async (email: string) => {
      const res = await ctx.authService.login({ email, password: 'Demo1234!' });
      return res.token;
    };

    const plannerToken = await loginToken('planner1@demo.kr');
    const partnerApprovedToken = await loginToken('partner1@demo.kr');
    const partnerPendingToken = await loginToken('partner_pending@demo.kr');
    const adminToken = await loginToken('admin@demo.kr');

    // requireRole('ADMIN') matrix
    expect((await request(testApp).get('/test/admin-only')).status).toBe(401);
    expect(
      (await request(testApp).get('/test/admin-only').set('Authorization', `Bearer ${plannerToken}`))
        .status,
    ).toBe(403);
    expect(
      (
        await request(testApp)
          .get('/test/admin-only')
          .set('Authorization', `Bearer ${partnerApprovedToken}`)
      ).status,
    ).toBe(403);
    expect(
      (await request(testApp).get('/test/admin-only').set('Authorization', `Bearer ${adminToken}`))
        .status,
    ).toBe(200);

    // requireApprovedPartner matrix
    expect(
      (
        await request(testApp)
          .get('/test/approved-partner')
          .set('Authorization', `Bearer ${plannerToken}`)
      ).status,
    ).toBe(403);
    const pendingRes = await request(testApp)
      .get('/test/approved-partner')
      .set('Authorization', `Bearer ${partnerPendingToken}`);
    expect(pendingRes.status).toBe(403);
    expect(pendingRes.body.error.code).toBe('PARTNER_NOT_APPROVED');
    expect(
      (
        await request(testApp)
          .get('/test/approved-partner')
          .set('Authorization', `Bearer ${partnerApprovedToken}`)
      ).status,
    ).toBe(200);
    expect(
      (
        await request(testApp)
          .get('/test/approved-partner')
          .set('Authorization', `Bearer ${adminToken}`)
      ).status,
    ).toBe(200);

    // Ownership helpers
    const plannerUser = {
      id: 1,
      email: 'planner1@demo.kr',
      name: '김기획',
      role: 'PLANNER' as const,
      organization: '서울문화기획',
      partnerApprovalStatus: 'NONE' as const,
      isActive: true,
    };
    const adminUser = { ...plannerUser, id: 6, role: 'ADMIN' as const };
    expect(() => assertSelfOrAdmin(plannerUser, 1)).not.toThrow();
    expect(() => assertSelfOrAdmin(plannerUser, 2)).toThrow(AppError);
    expect(() => assertSelfOrAdmin(adminUser, 2)).not.toThrow();
    expect(() => assertVenueOwnerOrAdmin(plannerUser, 3)).toThrow(AppError);
    expect(() => assertBookingAccess(plannerUser, { plannerId: 1, venuePartnerId: 3 })).not.toThrow();
    expect(() => assertBookingAccess(plannerUser, { plannerId: 2, venuePartnerId: 3 })).toThrow(
      AppError,
    );

    // Uniform error envelopes across 404, 409, 422, 500
    const res404 = await request(ctx.app).get('/api/does-not-exist');
    expect(res404.status).toBe(404);
    expect(res404.body.error.code).toBe('NOT_FOUND');

    const res409 = await request(testApp).get('/test/err-409');
    expect(res409.status).toBe(409);
    expect(res409.body.error.code).toBe('SLOT_OCCUPIED');

    const res422 = await request(testApp).get('/test/err-422');
    expect(res422.status).toBe(422);
    expect(res422.body.error.details).toEqual(['SAFETY_PLAN']);

    const res500 = await request(testApp).get('/test/err-500');
    expect(res500.status).toBe(500);
    expect(res500.body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(JSON.stringify(res500.body)).not.toContain('SECRET_SQL_LEAK');
    expect(JSON.stringify(res500.body)).not.toContain('stack');
  });
});
