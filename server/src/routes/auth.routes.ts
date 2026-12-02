import { Router, type CookieOptions } from 'express';
import type { AppConfig } from '../config/env.js';
import type { AuthMiddleware } from '../middleware/auth.js';
import { unauthorized } from '../middleware/errorHandler.js';
import type { AuthService } from '../services/auth.service.js';

const AUTH_COOKIE_NAME = 'auth_token';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export function createAuthRouter(
  authService: AuthService,
  authMiddleware: AuthMiddleware,
  config: AppConfig,
): Router {
  const router = Router();

  const cookieOptions: CookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.COOKIE_SECURE,
    path: '/',
    maxAge: SEVEN_DAYS_MS,
  };

  router.post('/register', async (req, res) => {
    const result = await authService.register(req.body);
    res.cookie(AUTH_COOKIE_NAME, result.token, cookieOptions);
    res.status(201).json(result);
  });

  router.post('/login', async (req, res) => {
    const result = await authService.login(req.body);
    res.cookie(AUTH_COOKIE_NAME, result.token, cookieOptions);
    res.status(200).json(result);
  });

  router.post('/logout', (_req, res) => {
    res.clearCookie(AUTH_COOKIE_NAME, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.COOKIE_SECURE,
      path: '/',
    });
    res.status(200).json({ ok: true });
  });

  router.get('/me', authMiddleware.requireAuth, (req, res) => {
    if (!req.user) {
      throw unauthorized('인증이 필요합니다.', 'UNAUTHORIZED');
    }
    const user = authService.getProfile(req.user.id);
    res.status(200).json({ user });
  });

  return router;
}
