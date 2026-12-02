import fs from 'node:fs';
import { createApp } from './app.js';
import { closeDatabase } from './db/connection.js';
import { seedDatabase } from './db/seed.js';

const ctx = createApp();

// Ensure upload directory exists outside public static paths
fs.mkdirSync(ctx.config.UPLOAD_DIR, { recursive: true });

// Auto-seed fresh/empty databases on boot so isolated DB_PATH smoke tests & E2E start immediately usable
const userCount = (ctx.db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt;
if (userCount === 0) {
  seedDatabase(ctx.db, { encryptionKey: ctx.config.ENCRYPTION_KEY });
}

// Background maintenance interval (every 5 minutes in non-test environments)
let maintenanceTimer: ReturnType<typeof setInterval> | null = null;
if (ctx.config.NODE_ENV !== 'test') {
  maintenanceTimer = setInterval(() => {
    try {
      ctx.bookingService.runMaintenance();
    } catch (err) {
      console.error('[maintenance] Periodic sweep error:', err);
    }
  }, 5 * 60 * 1000);
  maintenanceTimer.unref();
}

const server = ctx.app.listen(ctx.config.PORT, () => {
  console.log(
    `[server] Listening on http://127.0.0.1:${ctx.config.PORT} (env=${ctx.config.NODE_ENV}, db=${ctx.config.DB_PATH})`,
  );
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`[server] Received ${signal}, shutting down gracefully...`);
  if (maintenanceTimer) {
    clearInterval(maintenanceTimer);
  }
  server.close(() => {
    if (ctx.ownsDb) {
      closeDatabase(ctx.db);
    }
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
