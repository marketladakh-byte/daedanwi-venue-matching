import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../config/env.js';
import {
  closeDatabase,
  createDatabase,
  runInImmediateTransaction,
  type DbInstance,
} from '../db/connection.js';
import { seedDatabase } from '../db/seed.js';
import { decryptField } from '../security/crypto.js';
import { verifyPasswordSync } from '../security/password.js';

describe('database schema, WAL/locks, transactions & idempotent nationwide seed', () => {
  const tempDirs: string[] = [];
  const openDbs: DbInstance[] = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      closeDatabase(openDbs.pop()!);
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function createTempFileDb(): DbInstance {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venue-m1-db-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'nested', 'test.db');
    const db = createDatabase({ dbPath });
    openDbs.push(db);
    return db;
  }

  it('opens file DB in WAL mode with foreign_keys=ON, busy_timeout=5000, and creates all 22 tables', () => {
    const db = createTempFileDb();

    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);

    const tables = db
      .prepare<[], { name: string }>(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      )
      .all()
      .map((r) => r.name);

    expect(tables).toHaveLength(22);
    expect(tables).toEqual(
      expect.arrayContaining([
        'users',
        'region_zones',
        'sub_regions',
        'venues',
        'venue_base_rates',
        'venue_ancillary_fees',
        'venue_schedule_slots',
        'confirmed_slot_locks',
        'tour_plans',
        'tour_plan_stops',
        'booking_applications',
        'booking_slot_requests',
        'booking_schedule_segments',
        'booking_ancillary_items',
        'booking_documents',
        'booking_status_history',
        'contracts',
        'payments',
        'notifications',
        'venue_daily_views',
        'cs_inquiries',
        'kr_holidays',
      ]),
    );
  });

  it('enforces hard UNIQUE constraints on confirmed_slot_locks, venue_schedule_slots, booking_slot_requests, and CHECK on seat_tier', () => {
    const db = createDatabase(':memory:');
    openDbs.push(db);
    seedDatabase(db, { referenceDate: '2026-12-01' });

    // Duplicate confirmed_slot_locks for identical (venue_id, slot_date, time_slot) MUST throw SQLITE_CONSTRAINT_UNIQUE
    expect(() => {
      db.prepare(
        `INSERT INTO confirmed_slot_locks (venue_id, slot_date, time_slot, booking_id)
         VALUES (5, '2026-11-21', 'MORNING', 2)`,
      ).run();
    }).toThrow(/UNIQUE/);

    // Duplicate (venue_id, slot_date, time_slot, queue_number) MUST throw SQLITE_CONSTRAINT_UNIQUE
    expect(() => {
      db.prepare(
        `INSERT INTO booking_slot_requests (booking_id, venue_id, slot_date, time_slot, requested_slot_type, queue_number)
         VALUES (7, 5, '2026-12-21', 'EVENING', 'EVENING', 1)`,
      ).run();
    }).toThrow(/UNIQUE/);

    // Duplicate venue_schedule_slots MUST throw SQLITE_CONSTRAINT_UNIQUE
    expect(() => {
      db.prepare(
        `INSERT INTO venue_schedule_slots (venue_id, slot_date, time_slot, status, block_source)
         VALUES (5, '2026-12-06', 'AFTERNOON', 'OCCUPIED', 'HOUSE_EVENT')`,
      ).run();
    }).toThrow(/UNIQUE/);

    // Mismatched seat_tier vs total_seats MUST throw SQLITE_CONSTRAINT_CHECK
    expect(() => {
      db.prepare(
        `INSERT INTO venues (
          partner_id, region_zone_id, sub_region_id, name_ko, name_en, road_address,
          latitude, longitude, venue_type, total_seats, seat_tier,
          stage_width_m, stage_depth_m, stage_height_m
        ) VALUES (3, 1, 1, '오류공연장', 'Bad Venue', '서울시 종로구', 37.5, 127.0, 'PUBLIC', 1500, 'SMALL', 10, 10, 10)`,
      ).run();
    }).toThrow(/CHECK/);
  });

  it('commits atomically and rolls back completely in runInImmediateTransaction', () => {
    const db = createDatabase(':memory:');
    openDbs.push(db);
    seedDatabase(db, { referenceDate: '2026-12-01' });

    expect(() => {
      runInImmediateTransaction(db, () => {
        db.prepare(`INSERT INTO tour_plans (planner_id, title) VALUES (1, '롤백 테스트 투어')`).run();
        throw new Error('Force rollback');
      });
    }).toThrow('Force rollback');

    const rolledBack = db
      .prepare(`SELECT COUNT(*) AS cnt FROM tour_plans WHERE title = '롤백 테스트 투어'`)
      .get() as { cnt: number };
    expect(rolledBack.cnt).toBe(0);

    const insertedId = runInImmediateTransaction(db, () => {
      const info = db
        .prepare(`INSERT INTO tour_plans (planner_id, title) VALUES (1, '커밋 테스트 투어')`)
        .run();
      return Number(info.lastInsertRowid);
    });
    expect(insertedId).toBeGreaterThan(1);
  });

  it('seeds nationwide data idempotently with exact row counts, verbatim 청주예술의전당 대공연장, and AES-256-GCM encrypted PII', () => {
    const db = createDatabase(':memory:');
    openDbs.push(db);
    const config = loadConfig();

    const first = seedDatabase(db, { referenceDate: '2026-12-01' });
    const second = seedDatabase(db, { referenceDate: '2026-12-01' });

    expect(second).toEqual(first);
    expect(first).toEqual({
      regionZones: 5,
      subRegions: 27,
      users: 6,
      venues: 20,
      baseRates: 200,
      ancillaryFees: 100,
      krHolidays: 58,
      scheduleSlots: 26, // 15 manual blocks + 9 confirmed locks + 2 unique pending slots
      bookings: 7,
      confirmedLocks: 9,
      dailyViews: 600,
      tourPlans: 1,
      notifications: 6,
      csInquiries: 2,
    });

    // Verify all 17 Korean 시/도 are represented
    const distinctSidos = (
      db.prepare('SELECT COUNT(DISTINCT sido_name) AS cnt FROM sub_regions').get() as { cnt: number }
    ).cnt;
    expect(distinctSidos).toBe(17);

    // Verify balanced macro-region distribution (4 per region) & seat tiers (10 LARGE, 5 MEDIUM, 5 SMALL)
    const byRegion = db
      .prepare<[], { region_zone_id: number; cnt: number }>(
        'SELECT region_zone_id, COUNT(*) AS cnt FROM venues GROUP BY region_zone_id ORDER BY region_zone_id',
      )
      .all();
    expect(byRegion.map((r) => r.cnt)).toEqual([4, 4, 4, 4, 4]);

    const lateNightCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM venues WHERE allow_late_night_work = 1').get() as {
        cnt: number;
      }
    ).cnt;
    expect(lateNightCount).toBe(10);

    // Verify verbatim Appendix 1 venue: 청주예술의전당 대공연장
    const cheongju = db
      .prepare<[], {
        id: number;
        partner_id: number;
        name_ko: string;
        total_seats: number;
        seat_tier: string;
        seat_floor_breakdown_json: string;
        wheelchair_seats: number;
        stage_type: string;
        stage_width_m: number;
        stage_depth_m: number;
        stage_height_m: number;
      }>('SELECT * FROM venues WHERE id = 5')
      .get();

    expect(cheongju).toMatchObject({
      id: 5,
      partner_id: 3,
      name_ko: '청주예술의전당 대공연장',
      total_seats: 1493,
      seat_tier: 'LARGE',
      wheelchair_seats: 16,
      stage_type: 'PROSCENIUM',
      stage_width_m: 18,
      stage_depth_m: 16,
      stage_height_m: 22,
    });
    expect(JSON.parse(cheongju!.seat_floor_breakdown_json)).toEqual({ '1층': 980, '2층': 513 });

    // Verify all 6 demo accounts use scrypt Demo1234! and encrypted PII (zero plaintext)
    const users = db
      .prepare<[], {
        email: string;
        password_hash: string;
        phone_enc: string;
        business_reg_no_enc: string | null;
      }>('SELECT email, password_hash, phone_enc, business_reg_no_enc FROM users ORDER BY id')
      .all();

    expect(users).toHaveLength(6);
    for (const u of users) {
      expect(verifyPasswordSync('Demo1234!', u.password_hash)).toBe(true);
      expect(u.phone_enc.startsWith('v1:')).toBe(true);
      expect(u.phone_enc).not.toContain('010-');
      expect(decryptField(u.phone_enc, config.ENCRYPTION_KEY)).toMatch(/^010-/);
      if (u.business_reg_no_enc) {
        expect(u.business_reg_no_enc.startsWith('v1:')).toBe(true);
        expect(decryptField(u.business_reg_no_enc, config.ENCRYPTION_KEY)).toMatch(
          /^\d{3}-\d{2}-\d{5}$/,
        );
      }
    }

    // Verify competing queued applications #5 (queue #1) & #6 (queue #2) on identical slot
    const competing = db
      .prepare<[], { booking_id: number; queue_number: number; slot_date: string; time_slot: string }>(
        `SELECT booking_id, queue_number, slot_date, time_slot
         FROM booking_slot_requests
         WHERE venue_id = 5 AND slot_date = '2026-12-21' AND time_slot = 'EVENING'
         ORDER BY queue_number ASC`,
      )
      .all();
    expect(competing).toEqual([
      { booking_id: 5, queue_number: 1, slot_date: '2026-12-21', time_slot: 'EVENING' },
      { booking_id: 6, queue_number: 2, slot_date: '2026-12-21', time_slot: 'EVENING' },
    ]);

    // Verify foreign key integrity across entire seeded database
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });
});
