-- =============================================================================
-- 대단위전국매칭 (Nationwide Performing Arts Venue Matching & Rental Platform)
-- SQLite Normalized Relational Schema — 22 Tables + Constraints + 32 Indexes
-- Requires: PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;
-- =============================================================================

-- 1. users: 3-role RBAC (PLANNER / PARTNER / ADMIN) + partner onboarding + encrypted PII
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('PLANNER', 'PARTNER', 'ADMIN')),
  organization TEXT NOT NULL DEFAULT '',
  phone_enc TEXT,
  business_reg_no_enc TEXT,
  partner_approval_status TEXT NOT NULL DEFAULT 'NONE'
    CHECK (partner_approval_status IN ('NONE', 'PENDING', 'APPROVED', 'REJECTED')),
  partner_rejection_reason TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 2. region_zones: 5 macro-regions (Admin-managed master taxonomy, A-01)
CREATE TABLE IF NOT EXISTS region_zones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name_ko TEXT NOT NULL UNIQUE,
  display_order INTEGER NOT NULL DEFAULT 0,
  center_lat REAL NOT NULL CHECK (center_lat BETWEEN 32.0 AND 39.5),
  center_lng REAL NOT NULL CHECK (center_lng BETWEEN 124.0 AND 132.0),
  svg_meta_json TEXT NOT NULL DEFAULT '{}',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 3. sub_regions: 17 시/도 + 시/군/구 sub-region hierarchy (A-01)
CREATE TABLE IF NOT EXISTS sub_regions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  zone_id INTEGER NOT NULL REFERENCES region_zones(id) ON DELETE RESTRICT,
  sido_name TEXT NOT NULL,
  sigungu_name TEXT NOT NULL,
  admin_code TEXT UNIQUE,
  lat REAL NOT NULL CHECK (lat BETWEEN 32.0 AND 39.5),
  lng REAL NOT NULL CHECK (lng BETWEEN 124.0 AND 132.0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(zone_id, sido_name, sigungu_name)
);

-- 4. venues: Full merged §2.1 + Appendix 1 partner registration schema (A-02, A-13)
CREATE TABLE IF NOT EXISTS venues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  partner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  region_zone_id INTEGER NOT NULL REFERENCES region_zones(id) ON DELETE RESTRICT,
  sub_region_id INTEGER NOT NULL REFERENCES sub_regions(id) ON DELETE RESTRICT,

  -- Basic Info (App.1 §1, required)
  name_ko TEXT NOT NULL,
  name_en TEXT NOT NULL,
  road_address TEXT NOT NULL,
  detail_address TEXT NOT NULL DEFAULT '',
  latitude REAL NOT NULL CHECK (latitude BETWEEN 32.0 AND 39.5),
  longitude REAL NOT NULL CHECK (longitude BETWEEN 124.0 AND 132.0),
  venue_type TEXT NOT NULL CHECK (venue_type IN (
    'PUBLIC', 'PRIVATE', 'DAEHAKRO_SMALL', 'CONCERT_HALL', 'ARTS_CENTER', 'MULTI_PURPOSE', 'OUTDOOR', 'OTHER'
  )),
  genres_json TEXT NOT NULL DEFAULT '[]',
  description TEXT NOT NULL DEFAULT '',

  -- Facility Specs (App.1 §2 + §2.1 batten_count)
  total_seats INTEGER NOT NULL CHECK (total_seats > 0),
  seat_tier TEXT NOT NULL CHECK (
    (seat_tier = 'SMALL' AND total_seats < 300) OR
    (seat_tier = 'MEDIUM' AND total_seats >= 300 AND total_seats < 1000) OR
    (seat_tier = 'LARGE' AND total_seats >= 1000)
  ),
  seat_floor_breakdown_json TEXT NOT NULL DEFAULT '{}',
  has_accessible_seats INTEGER NOT NULL DEFAULT 1 CHECK (has_accessible_seats IN (0, 1)),
  wheelchair_seats INTEGER NOT NULL DEFAULT 0 CHECK (wheelchair_seats >= 0),
  stage_type TEXT NOT NULL DEFAULT 'PROSCENIUM' CHECK (stage_type IN (
    'PROSCENIUM', 'BLACK_BOX', 'THRUST', 'ARENA', 'CONCERT_PLATFORM', 'OUTDOOR', 'OTHER'
  )),
  stage_width_m REAL NOT NULL CHECK (stage_width_m > 0),
  stage_depth_m REAL NOT NULL CHECK (stage_depth_m > 0),
  stage_height_m REAL NOT NULL CHECK (stage_height_m > 0),
  batten_count INTEGER NOT NULL DEFAULT 0 CHECK (batten_count >= 0),

  -- Loading Dock & Parking (App.1 L76 — OPTIONAL / nullable)
  loading_dock_height_m REAL CHECK (loading_dock_height_m IS NULL OR loading_dock_height_m > 0),
  loading_dock_width_m REAL CHECK (loading_dock_width_m IS NULL OR loading_dock_width_m > 0),
  has_freight_elevator INTEGER CHECK (has_freight_elevator IS NULL OR has_freight_elevator IN (0, 1)),
  parking_capacity INTEGER CHECK (parking_capacity IS NULL OR parking_capacity >= 0),

  -- Dressing Rooms & Ancillary Facilities (App.1 L77 — required)
  dressing_room_count INTEGER NOT NULL DEFAULT 0 CHECK (dressing_room_count >= 0),
  dressing_room_capacity INTEGER NOT NULL DEFAULT 0 CHECK (dressing_room_capacity >= 0),
  has_rehearsal_room INTEGER NOT NULL DEFAULT 0 CHECK (has_rehearsal_room IN (0, 1)),
  rehearsal_room_detail TEXT,
  has_lobby INTEGER NOT NULL DEFAULT 1 CHECK (has_lobby IN (0, 1)),

  -- Equipment Specs & PDF (App.1 L78 — OPTIONAL / nullable)
  sound_equipment_json TEXT,
  lighting_equipment_json TEXT,
  video_equipment_json TEXT,
  equipment_spec_pdf_path TEXT,
  equipment_spec_pdf_name TEXT,

  -- Rental Rules & Policy (App.1 L81 — required)
  allow_late_night_work INTEGER NOT NULL DEFAULT 0 CHECK (allow_late_night_work IN (0, 1)),
  noise_restriction TEXT NOT NULL DEFAULT '',
  allow_fire_pyro INTEGER NOT NULL DEFAULT 0 CHECK (allow_fire_pyro IN (0, 1)),
  allow_confetti INTEGER NOT NULL DEFAULT 0 CHECK (allow_confetti IN (0, 1)),
  allow_food_beverage INTEGER NOT NULL DEFAULT 0 CHECK (allow_food_beverage IN (0, 1)),
  rental_policy_text TEXT NOT NULL DEFAULT '',
  payment_deadline_business_days INTEGER NOT NULL DEFAULT 3 CHECK (payment_deadline_business_days BETWEEN 1 AND 30),
  deposit_rate_pct INTEGER NOT NULL DEFAULT 30 CHECK (deposit_rate_pct BETWEEN 10 AND 100),

  -- Admin Onboarding Approval (A-13)
  approval_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED')),
  approval_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 5. venue_base_rates: Weekday/Weekend × 5-slot base rental pricing (A-04, A-09)
CREATE TABLE IF NOT EXISTS venue_base_rates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venue_id INTEGER NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  day_type TEXT NOT NULL CHECK (day_type IN ('WEEKDAY', 'WEEKEND')),
  time_slot TEXT NOT NULL CHECK (time_slot IN ('MORNING', 'AFTERNOON', 'EVENING', 'FULL_DAY', 'LATE_NIGHT_SETUP')),
  price_krw INTEGER NOT NULL CHECK (price_krw >= 0),
  UNIQUE(venue_id, day_type, time_slot)
);

-- 6. venue_ancillary_fees: HVAC, piano tuning, special lighting, extra crew, gear (App.1 L80)
CREATE TABLE IF NOT EXISTS venue_ancillary_fees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venue_id INTEGER NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('HVAC', 'PIANO_TUNING', 'SPECIAL_LIGHTING', 'EXTRA_STAFF', 'EQUIPMENT', 'OTHER')),
  item_name TEXT NOT NULL,
  unit_type TEXT NOT NULL CHECK (unit_type IN ('PER_HOUR', 'PER_DAY', 'PER_SESSION', 'FLAT')),
  unit_price_krw INTEGER NOT NULL CHECK (unit_price_krw >= 0),
  is_required INTEGER NOT NULL DEFAULT 0 CHECK (is_required IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  UNIQUE(venue_id, category, item_name)
);

-- 7. tour_plans: Multi-region tour planner workspace headers (§2.2 L23)
CREATE TABLE IF NOT EXISTS tour_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  planner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 8. booking_applications: Core rental application + unified 11-state lifecycle (A-05..A-09, A-11)
CREATE TABLE IF NOT EXISTS booking_applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_no TEXT NOT NULL UNIQUE,
  venue_id INTEGER NOT NULL REFERENCES venues(id) ON DELETE RESTRICT,
  planner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  tour_plan_id INTEGER REFERENCES tour_plans(id) ON DELETE SET NULL,

  -- Performance metadata (§2.3 L27)
  performance_title TEXT NOT NULL,
  performance_genre TEXT NOT NULL,
  host_org TEXT NOT NULL,
  organizer_org TEXT NOT NULL,
  organizer_contact_enc TEXT NOT NULL,
  expected_audience_count INTEGER NOT NULL CHECK (expected_audience_count > 0),
  notes TEXT NOT NULL DEFAULT '',

  -- Unified state machine (10 PRD states + CANCELLED)
  status TEXT NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN (
    'SUBMITTED', 'UNDER_REVIEW', 'SUPPLEMENT_REQUESTED', 'CONDITIONALLY_APPROVED',
    'APPROVED', 'CONTRACT_SIGNED', 'PAYMENT_PENDING', 'CONFIRMED',
    'REJECTED', 'AUTO_CANCELLED', 'CANCELLED'
  )),
  review_comment TEXT,
  rejection_reason TEXT,
  supplement_request_reason TEXT,
  conditional_terms TEXT,
  conditions_accepted_at TEXT,

  -- Itemized financials in KRW (A-09)
  base_fee_krw INTEGER NOT NULL DEFAULT 0 CHECK (base_fee_krw >= 0),
  ancillary_fee_krw INTEGER NOT NULL DEFAULT 0 CHECK (ancillary_fee_krw >= 0),
  subtotal_krw INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_krw >= 0),
  vat_krw INTEGER NOT NULL DEFAULT 0 CHECK (vat_krw >= 0),
  total_fee_krw INTEGER NOT NULL DEFAULT 0 CHECK (total_fee_krw >= 0),
  deposit_fee_krw INTEGER NOT NULL DEFAULT 0 CHECK (deposit_fee_krw >= 0),

  -- Lifecycle & deadline timestamps (ISO-8601 UTC)
  submitted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  approved_at TEXT,
  payment_due_at TEXT,
  confirmed_at TEXT,
  cancelled_at TEXT,
  deadline_reminded_at TEXT,
  d_day_reminded_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 9. venue_schedule_slots: Atomic date×slot availability & partner blocks (A-04, F-19)
CREATE TABLE IF NOT EXISTS venue_schedule_slots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venue_id INTEGER NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  slot_date TEXT NOT NULL CHECK (length(slot_date) = 10),
  time_slot TEXT NOT NULL CHECK (time_slot IN ('MORNING', 'AFTERNOON', 'EVENING', 'LATE_NIGHT_SETUP')),
  status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'PENDING', 'OCCUPIED')),
  block_source TEXT NOT NULL DEFAULT 'NONE'
    CHECK (block_source IN ('NONE', 'CONFIRMED_BOOKING', 'HOUSE_EVENT', 'MAINTENANCE')),
  block_title TEXT,
  confirmed_booking_id INTEGER REFERENCES booking_applications(id) ON DELETE SET NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(venue_id, slot_date, time_slot)
);

-- 10. confirmed_slot_locks: HARD DB uniqueness guard preventing double-confirmation (A-06)
CREATE TABLE IF NOT EXISTS confirmed_slot_locks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venue_id INTEGER NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  slot_date TEXT NOT NULL CHECK (length(slot_date) = 10),
  time_slot TEXT NOT NULL CHECK (time_slot IN ('MORNING', 'AFTERNOON', 'EVENING', 'LATE_NIGHT_SETUP')),
  booking_id INTEGER NOT NULL REFERENCES booking_applications(id) ON DELETE CASCADE,
  locked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(venue_id, slot_date, time_slot)
);

-- 11. tour_plan_stops: Ordered tour cart items across venues & dates (§2.2 L23)
CREATE TABLE IF NOT EXISTS tour_plan_stops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tour_plan_id INTEGER NOT NULL REFERENCES tour_plans(id) ON DELETE CASCADE,
  venue_id INTEGER NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  slot_date TEXT NOT NULL CHECK (length(slot_date) = 10),
  time_slot TEXT NOT NULL CHECK (time_slot IN ('MORNING', 'AFTERNOON', 'EVENING', 'FULL_DAY', 'LATE_NIGHT_SETUP')),
  stop_order INTEGER NOT NULL DEFAULT 1 CHECK (stop_order >= 1),
  linked_booking_id INTEGER REFERENCES booking_applications(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(tour_plan_id, venue_id, slot_date, time_slot)
);

-- 12. booking_slot_requests: Atomic booked slots + monotonic FIFO queue_number (A-04, A-06)
CREATE TABLE IF NOT EXISTS booking_slot_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES booking_applications(id) ON DELETE CASCADE,
  venue_id INTEGER NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  slot_date TEXT NOT NULL CHECK (length(slot_date) = 10),
  time_slot TEXT NOT NULL CHECK (time_slot IN ('MORNING', 'AFTERNOON', 'EVENING', 'LATE_NIGHT_SETUP')),
  requested_slot_type TEXT NOT NULL CHECK (requested_slot_type IN ('MORNING', 'AFTERNOON', 'EVENING', 'FULL_DAY', 'LATE_NIGHT_SETUP')),
  queue_number INTEGER NOT NULL CHECK (queue_number >= 1),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(booking_id, slot_date, time_slot),
  UNIQUE(venue_id, slot_date, time_slot, queue_number)
);

-- 13. booking_schedule_segments: 4-phase setup→rehearsal→performance→strike schedule (§2.3 L27)
CREATE TABLE IF NOT EXISTS booking_schedule_segments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES booking_applications(id) ON DELETE CASCADE,
  phase TEXT NOT NULL CHECK (phase IN ('SETUP', 'REHEARSAL', 'PERFORMANCE', 'STRIKE')),
  start_datetime TEXT NOT NULL,
  end_datetime TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  CHECK (start_datetime < end_datetime),
  UNIQUE(booking_id, phase, start_datetime, end_datetime)
);

-- 14. booking_ancillary_items: Immutable booking-time snapshot of selected ancillary fees (A-09)
CREATE TABLE IF NOT EXISTS booking_ancillary_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES booking_applications(id) ON DELETE CASCADE,
  ancillary_fee_id INTEGER REFERENCES venue_ancillary_fees(id) ON DELETE SET NULL,
  item_name TEXT NOT NULL,
  unit_type TEXT NOT NULL CHECK (unit_type IN ('PER_HOUR', 'PER_DAY', 'PER_SESSION', 'FLAT')),
  unit_price_krw INTEGER NOT NULL CHECK (unit_price_krw >= 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  line_total_krw INTEGER NOT NULL CHECK (line_total_krw >= 0),
  UNIQUE(booking_id, item_name)
);

-- 15. booking_documents: 4 mandatory docs + versioned supplement re-uploads (F-10, A-11)
CREATE TABLE IF NOT EXISTS booking_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES booking_applications(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL CHECK (doc_type IN (
    'PERFORMANCE_PROPOSAL', 'CAST_STAFF_ROSTER', 'SAFETY_PLAN',
    'BUSINESS_REG_CERT', 'SUPPLEMENT', 'CONDITIONAL_DOC', 'SIGNED_CONTRACT'
  )),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  original_filename TEXT NOT NULL,
  stored_filename TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes > 0),
  checksum_sha256 TEXT NOT NULL,
  supplement_note TEXT,
  uploaded_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  uploaded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(booking_id, doc_type, version)
);

-- 16. booking_status_history: Full workflow transition audit log (F-12)
CREATE TABLE IF NOT EXISTS booking_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES booking_applications(id) ON DELETE CASCADE,
  from_status TEXT CHECK (from_status IS NULL OR from_status IN (
    'SUBMITTED', 'UNDER_REVIEW', 'SUPPLEMENT_REQUESTED', 'CONDITIONALLY_APPROVED',
    'APPROVED', 'CONTRACT_SIGNED', 'PAYMENT_PENDING', 'CONFIRMED',
    'REJECTED', 'AUTO_CANCELLED', 'CANCELLED'
  )),
  to_status TEXT NOT NULL CHECK (to_status IN (
    'SUBMITTED', 'UNDER_REVIEW', 'SUPPLEMENT_REQUESTED', 'CONDITIONALLY_APPROVED',
    'APPROVED', 'CONTRACT_SIGNED', 'PAYMENT_PENDING', 'CONFIRMED',
    'REJECTED', 'AUTO_CANCELLED', 'CANCELLED'
  )),
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('PLANNER', 'PARTNER', 'ADMIN', 'SYSTEM')),
  action TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 17. contracts: Modusign-compatible e-contract + SHA-256 signed PDF (F-13, A-11)
CREATE TABLE IF NOT EXISTS contracts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL UNIQUE REFERENCES booking_applications(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'MODUSIGN_SANDBOX' CHECK (provider IN ('MODUSIGN_SANDBOX', 'MODUSIGN')),
  external_document_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SENT', 'SIGNED', 'COMPLETED', 'VOIDED')),
  signer_name TEXT NOT NULL,
  signature_data_enc TEXT,
  contract_hash_sha256 TEXT,
  signed_pdf_path TEXT,
  signed_at TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 18. payments: PG transactions + idempotency + settlement ledger (F-14, A-09, A-11)
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES booking_applications(id) ON DELETE CASCADE,
  payment_type TEXT NOT NULL CHECK (payment_type IN ('DEPOSIT', 'BALANCE', 'FULL')),
  method TEXT NOT NULL CHECK (method IN ('CARD', 'VIRTUAL_ACCOUNT', 'BANK_TRANSFER')),
  pg_provider TEXT NOT NULL DEFAULT 'PG_SANDBOX',
  pg_transaction_id TEXT NOT NULL UNIQUE,
  idempotency_key TEXT UNIQUE,
  amount_krw INTEGER NOT NULL CHECK (amount_krw > 0),
  base_fee_krw INTEGER NOT NULL DEFAULT 0 CHECK (base_fee_krw >= 0),
  ancillary_fee_krw INTEGER NOT NULL DEFAULT 0 CHECK (ancillary_fee_krw >= 0),
  vat_krw INTEGER NOT NULL DEFAULT 0 CHECK (vat_krw >= 0),
  status TEXT NOT NULL DEFAULT 'READY' CHECK (status IN (
    'READY', 'WAITING_FOR_DEPOSIT', 'PAID', 'FAILED', 'CANCELLED', 'REFUNDED'
  )),
  settlement_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (settlement_status IN (
    'PENDING', 'SETTLED', 'REFUNDED'
  )),
  virtual_account_info_enc TEXT,
  receipt_no TEXT,
  paid_at TEXT,
  settled_at TEXT,
  refunded_at TEXT,
  refund_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 19. notifications: In-app inbox + multi-channel delivery logs (F-16)
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  booking_id INTEGER REFERENCES booking_applications(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('IN_APP', 'PUSH', 'EMAIL', 'ALIMTALK', 'SMS')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT 'SENT' CHECK (delivery_status IN ('PENDING', 'SENT', 'FAILED', 'FALLBACK_SENT')),
  error_message TEXT,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  read_at TEXT,
  sent_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 20. venue_daily_views: Daily view counts for regional peer-comparison analytics (A-10)
CREATE TABLE IF NOT EXISTS venue_daily_views (
  venue_id INTEGER NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
  view_date TEXT NOT NULL CHECK (length(view_date) = 10),
  view_count INTEGER NOT NULL DEFAULT 0 CHECK (view_count >= 0),
  PRIMARY KEY (venue_id, view_date)
);

-- 21. cs_inquiries: Admin CS ticket queue (A-13, F-22)
CREATE TABLE IF NOT EXISTS cs_inquiries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  booking_id INTEGER REFERENCES booking_applications(id) ON DELETE SET NULL,
  category TEXT NOT NULL DEFAULT 'GENERAL' CHECK (category IN ('BOOKING', 'CONTRACT', 'PAYMENT', 'VENUE', 'ACCOUNT', 'GENERAL', 'OTHER')),
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'RESOLVED')),
  admin_reply TEXT,
  resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  resolved_at TEXT
);

-- 22. kr_holidays: Korean public & substitute holidays 2025–2027 (A-08, A-09)
CREATE TABLE IF NOT EXISTS kr_holidays (
  holiday_date TEXT PRIMARY KEY CHECK (length(holiday_date) = 10),
  name TEXT NOT NULL,
  year INTEGER NOT NULL CHECK (year BETWEEN 2020 AND 2050),
  is_substitute INTEGER NOT NULL DEFAULT 0 CHECK (is_substitute IN (0, 1))
);

-- =============================================================================
-- Performance & Concurrency Indexes (32 Indexes)
-- =============================================================================

-- Users & Regions
CREATE INDEX IF NOT EXISTS idx_users_role_approval ON users(role, partner_approval_status);
CREATE INDEX IF NOT EXISTS idx_sub_regions_zone ON sub_regions(zone_id);
CREATE INDEX IF NOT EXISTS idx_sub_regions_sido_sigungu ON sub_regions(sido_name, sigungu_name);

-- Venues (multi-condition search, map bbox, partner portal, peer analytics)
CREATE INDEX IF NOT EXISTS idx_venues_approval_region_tier ON venues(approval_status, region_zone_id, seat_tier);
CREATE INDEX IF NOT EXISTS idx_venues_partner ON venues(partner_id);
CREATE INDEX IF NOT EXISTS idx_venues_sub_region ON venues(sub_region_id);
CREATE INDEX IF NOT EXISTS idx_venues_geo ON venues(latitude, longitude);
CREATE INDEX IF NOT EXISTS idx_venues_type ON venues(venue_type);
CREATE INDEX IF NOT EXISTS idx_ancillary_venue_active ON venue_ancillary_fees(venue_id, is_active);

-- Schedules & Concurrency Locks
CREATE INDEX IF NOT EXISTS idx_schedule_venue_date_status ON venue_schedule_slots(venue_id, slot_date, status);
CREATE INDEX IF NOT EXISTS idx_schedule_date_status ON venue_schedule_slots(slot_date, status);
CREATE INDEX IF NOT EXISTS idx_locks_booking ON confirmed_slot_locks(booking_id);

-- Tour Planner
CREATE INDEX IF NOT EXISTS idx_tour_plans_planner ON tour_plans(planner_id);
CREATE INDEX IF NOT EXISTS idx_tour_stops_plan_order ON tour_plan_stops(tour_plan_id, stop_order);
CREATE INDEX IF NOT EXISTS idx_tour_stops_venue_date ON tour_plan_stops(venue_id, slot_date);

-- Bookings, Queueing, Docs & Audit
CREATE INDEX IF NOT EXISTS idx_bookings_planner_status ON booking_applications(planner_id, status);
CREATE INDEX IF NOT EXISTS idx_bookings_venue_status ON booking_applications(venue_id, status);
CREATE INDEX IF NOT EXISTS idx_bookings_expiry ON booking_applications(status, payment_due_at);
CREATE INDEX IF NOT EXISTS idx_bookings_dday ON booking_applications(status, d_day_reminded_at);
CREATE INDEX IF NOT EXISTS idx_slot_req_lookup ON booking_slot_requests(venue_id, slot_date, time_slot);
CREATE INDEX IF NOT EXISTS idx_segments_booking ON booking_schedule_segments(booking_id, start_datetime);
CREATE INDEX IF NOT EXISTS idx_booking_ancillary_booking ON booking_ancillary_items(booking_id);
CREATE INDEX IF NOT EXISTS idx_docs_booking ON booking_documents(booking_id);
CREATE INDEX IF NOT EXISTS idx_history_booking_time ON booking_status_history(booking_id, created_at);

-- Payments, Notifications, Analytics, CS & Holidays
CREATE INDEX IF NOT EXISTS idx_payments_booking_status ON payments(booking_id, status);
CREATE INDEX IF NOT EXISTS idx_payments_status_paid_at ON payments(status, paid_at);
CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_booking ON notifications(booking_id);
CREATE INDEX IF NOT EXISTS idx_daily_views_date ON venue_daily_views(view_date);
CREATE INDEX IF NOT EXISTS idx_cs_user ON cs_inquiries(user_id);
CREATE INDEX IF NOT EXISTS idx_cs_status_created ON cs_inquiries(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_holidays_year ON kr_holidays(year);
