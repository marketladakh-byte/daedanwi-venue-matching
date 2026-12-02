import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import { InMemoryTTLCache, type CacheStore } from './adapters/cache.js';
import { ModusignSandboxAdapter, type ESignAdapter } from './adapters/esign.js';
import { SandboxKoreaMapAdapter, type MapAdapter } from './adapters/map.js';
import {
  MultiChannelNotificationAdapter,
  type NotificationChannelAdapter,
} from './adapters/notification.js';
import { SandboxPaymentGatewayAdapter, type PaymentGatewayAdapter } from './adapters/payment.js';
import { loadConfig, type AppConfig } from './config/env.js';
import { createDatabase, type DbInstance } from './db/connection.js';
import { createAuthMiddleware, type AuthMiddleware } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createAdminRouter } from './routes/admin.routes.js';
import { createAuthRouter } from './routes/auth.routes.js';
import { createBookingsRouter } from './routes/bookings.routes.js';
import { createCsTicketsRouter } from './routes/csTickets.routes.js';
import { createNotificationsRouter } from './routes/notifications.routes.js';
import { createPartnerRouter } from './routes/partner.routes.js';
import { createPlannerRouter } from './routes/planner.routes.js';
import { createRegionsRouter } from './routes/regions.routes.js';
import { createSystemRouter } from './routes/system.routes.js';
import { createTourPlansRouter } from './routes/tourPlans.routes.js';
import { createVenuesRouter } from './routes/venues.routes.js';
import { FieldCipher } from './security/crypto.js';
import { AdminService } from './services/admin.service.js';
import { AnalyticsService } from './services/analytics.service.js';
import { AuthService } from './services/auth.service.js';
import { BookingService } from './services/booking.service.js';
import { ContractPaymentService } from './services/contractPayment.service.js';
import { NotificationService } from './services/notification.service.js';
import { PartnerService } from './services/partner.service.js';
import { ScheduleService } from './services/schedule.service.js';
import { TourPlanService } from './services/tourPlan.service.js';
import { VenueService } from './services/venue.service.js';

export interface CreateAppOptions {
  db?: DbInstance;
  config?: Partial<AppConfig>;
  cache?: CacheStore;
  mapAdapter?: MapAdapter;
  esignAdapter?: ESignAdapter;
  paymentAdapter?: PaymentGatewayAdapter;
  notificationAdapter?: NotificationChannelAdapter;
}

export interface AppContext {
  app: Express;
  db: DbInstance;
  config: AppConfig;
  cache: CacheStore;
  cipher: FieldCipher;
  authMiddleware: AuthMiddleware;
  authService: AuthService;
  scheduleService: ScheduleService;
  venueService: VenueService;
  tourPlanService: TourPlanService;
  notificationService: NotificationService;
  bookingService: BookingService;
  contractPaymentService: ContractPaymentService;
  partnerService: PartnerService;
  analyticsService: AnalyticsService;
  adminService: AdminService;
  ownsDb: boolean;
}

function resolveClientDistDir(): string | null {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, '../../../client/dist'),
    path.resolve(currentDir, '../../client/dist'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return null;
}

export function createApp(options: CreateAppOptions = {}): AppContext {
  const config = loadConfig(options.config);
  const ownsDb = options.db === undefined;
  const db = options.db ?? createDatabase({ dbPath: config.DB_PATH });
  const cache = options.cache ?? new InMemoryTTLCache();
  const cipher = new FieldCipher(config.ENCRYPTION_KEY);

  const mapAdapter = options.mapAdapter ?? new SandboxKoreaMapAdapter();
  const esignAdapter = options.esignAdapter ?? new ModusignSandboxAdapter(config);
  const paymentAdapter = options.paymentAdapter ?? new SandboxPaymentGatewayAdapter();
  const notificationAdapter =
    options.notificationAdapter ?? new MultiChannelNotificationAdapter(db);

  const authMiddleware = createAuthMiddleware(db, config);
  const authService = new AuthService(db, config, cipher);
  const scheduleService = new ScheduleService(db, cache);
  const venueService = new VenueService(db, cache, config, scheduleService);
  const tourPlanService = new TourPlanService(db, scheduleService);
  const notificationService = new NotificationService(db, notificationAdapter);
  const bookingService = new BookingService(
    db,
    config,
    cipher,
    scheduleService,
    notificationService,
  );
  const contractPaymentService = new ContractPaymentService(
    db,
    config,
    cipher,
    esignAdapter,
    paymentAdapter,
    bookingService,
    scheduleService,
    notificationService,
  );
  const partnerService = new PartnerService(
    db,
    config,
    mapAdapter,
    venueService,
    scheduleService,
  );
  const analyticsService = new AnalyticsService(db, config);
  const adminService = new AdminService(db, cipher, venueService, notificationService);

  const app = express();
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '5mb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      res.status(200).json({
        status: 'ok',
        db: 'ok',
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({
        status: 'ok',
        db: 'error',
        timestamp: new Date().toISOString(),
      });
    }
  });

  app.use('/api/auth', createAuthRouter(authService, authMiddleware, config));
  app.use('/api/regions', createRegionsRouter(venueService));
  app.use('/api/venues', createVenuesRouter(venueService, scheduleService, authMiddleware));
  app.use('/api/tour-plans', createTourPlansRouter(tourPlanService, authMiddleware));
  app.use(
    '/api/bookings',
    createBookingsRouter(bookingService, contractPaymentService, authMiddleware),
  );
  app.use('/api/notifications', createNotificationsRouter(notificationService, authMiddleware));
  app.use('/api/system', createSystemRouter(bookingService, authMiddleware, config));
  app.use('/api/partner', createPartnerRouter(partnerService, analyticsService, authMiddleware));
  app.use('/api/planner', createPlannerRouter(analyticsService, authMiddleware));
  app.use(
    '/api/admin',
    createAdminRouter(adminService, partnerService, analyticsService, authMiddleware),
  );
  app.use('/api/cs-tickets', createCsTicketsRouter(adminService, authMiddleware));

  // Unmatched /api/* and confidential /uploads or /data paths return uniform JSON 404 envelope
  app.use('/api', notFoundHandler);
  app.use(['/uploads', '/data'], notFoundHandler);

  // Serve built Vite SPA static assets outside UPLOAD_DIR (never expose data/uploads!)
  const clientDistDir = resolveClientDistDir();
  if (clientDistDir) {
    app.use(express.static(clientDistDir, { index: 'index.html' }));
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
      res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  }

  // Uniform error handler
  app.use(errorHandler);

  return {
    app,
    db,
    config,
    cache,
    cipher,
    authMiddleware,
    authService,
    scheduleService,
    venueService,
    tourPlanService,
    notificationService,
    bookingService,
    contractPaymentService,
    partnerService,
    analyticsService,
    adminService,
    ownsDb,
  };
}
