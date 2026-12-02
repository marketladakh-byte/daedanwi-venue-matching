import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, '../../..');

export interface AppConfig {
  NODE_ENV: string;
  PORT: number;
  DB_PATH: string;
  UPLOAD_DIR: string;
  JWT_SECRET: string;
  JWT_EXPIRES_IN: string;
  ENCRYPTION_KEY: string;
  MAINTENANCE_KEY: string;
  COOKIE_SECURE: boolean;
  KOREAN_FONT_PATH: string;
  KOREAN_FONT_NAME: string;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const rawPort = overrides.PORT ?? Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(rawPort) || rawPort < 0 || rawPort > 65535) {
    throw new RangeError(`Invalid PORT value: ${String(rawPort)}`);
  }

  return {
    NODE_ENV: overrides.NODE_ENV ?? process.env.NODE_ENV ?? 'development',
    PORT: rawPort,
    DB_PATH: overrides.DB_PATH ?? process.env.DB_PATH ?? path.resolve(repoRoot, 'data/app.db'),
    UPLOAD_DIR:
      overrides.UPLOAD_DIR ?? process.env.UPLOAD_DIR ?? path.resolve(repoRoot, 'data/uploads'),
    JWT_SECRET:
      overrides.JWT_SECRET ??
      process.env.JWT_SECRET ??
      'dev-jwt-secret-daedanwi-nationwide-venue-platform-2026',
    JWT_EXPIRES_IN: overrides.JWT_EXPIRES_IN ?? process.env.JWT_EXPIRES_IN ?? '7d',
    ENCRYPTION_KEY:
      overrides.ENCRYPTION_KEY ??
      process.env.ENCRYPTION_KEY ??
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    MAINTENANCE_KEY:
      overrides.MAINTENANCE_KEY ?? process.env.MAINTENANCE_KEY ?? 'dev-maintenance-key',
    COOKIE_SECURE: overrides.COOKIE_SECURE ?? process.env.COOKIE_SECURE === 'true',
    KOREAN_FONT_PATH:
      overrides.KOREAN_FONT_PATH ??
      process.env.KOREAN_FONT_PATH ??
      '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    KOREAN_FONT_NAME:
      overrides.KOREAN_FONT_NAME ?? process.env.KOREAN_FONT_NAME ?? 'NotoSansCJKkr-Regular',
  };
}
