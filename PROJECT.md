# Project: 대단위전국매칭 (Nationwide Macro-Region Performing Arts Venue Search & Rental Management Platform)

> **Authoritative Spec Source:** Google Drive `대단위전국매칭/전국 대단위 권역별 공연장 검색 및 예약 관리 앱 기능 요구서` (121 lines, PRD §1–§4, Appendix 1, Appendix 2) & `/home/antigravity/.agents/teamwork/ORIGINAL_REQUEST.md`.

---

## Architecture

### Overview & Tech Stack
- **Form Factor:** Responsive Mobile + Web Full-Stack TypeScript Application (desktop `1280×800` & mobile `390×844` first-class support).
- **Monorepo (`pnpm` workspace):**
  - `shared/` — Canonical domain types, enums, Zod validation schemas (including Appendix 1 partner form), unified 10-state booking workflow state machine, Korean holiday & business-day calculator, pricing calculator.
  - `server/` — Node.js 22 + Express 5 + TypeScript + `better-sqlite3` (SQLite WAL mode, `BEGIN IMMEDIATE` transactional locks) + `multer` (protected uploads) + `jsonwebtoken` (HTTP-only JWT cookie + Bearer header support) + `crypto.scrypt` password hashing + AES-256-GCM field-level encryption + `exceljs` (`.xlsx`) + `pdfkit` (`.pdf` with embedded Korean TTF font).
  - `client/` — React 19 + Vite 6 + Tailwind CSS 4 + React Router + Recharts + Lucide icons. Built static bundle served by `server/` on `PORT` (default `3000`, env-configurable `PORT` & `DB_PATH` for isolated testing).
  - `e2e/` — Independent opaque-box Playwright + API E2E test suite (owned by E2E Testing Track).
- **Pluggable Adapters (`server/src/adapters/`):**
  - `CacheStore`: Redis-compatible async/sync TTL cache interface with in-memory TTL implementation and event-driven invalidation on venue/schedule/booking writes.
  - `MapAdapter`: Interactive 5-region Korea SVG Map + regional zoom/drilldown + venue pin clustering + offline-capable Korean address geocoding lookup (ready for Kakao/Naver Map key injection).
  - `ESignAdapter`: Modusign-compatible e-signature interface with built-in interactive signature & SHA-256 hashed signed contract PDF generator.
  - `PaymentGatewayAdapter`: PG interface supporting `CARD`, `VIRTUAL_ACCOUNT`, and `BANK_TRANSFER`, with idempotency keys, webhook verification, receipt generation, and automatic refund trigger on race-condition loss.
  - `NotificationChannelAdapter`: Multi-channel dispatcher persisting `IN_APP`, `PUSH`, `EMAIL`, `ALIMTALK` (with `SMS` fallback) delivery logs asynchronously without rolling back core booking transactions.

### Locked Architectural Decisions (Resolving Survey Ambiguities A-01..A-13)
1. **A-01 (5 Macro-Regions):** `CAPITAL` (`수도권`: 서울특별시, 인천광역시, 경기도), `CHUNGCHEONG` (`충청권`: 대전광역시, 세종특별자치시, 충청북도, 충청남도), `HONAM` (`호남권`: 광주광역시, 전북특별자치도, 전라남도), `YEONGNAM` (`영남권`: 부산광역시, 대구광역시, 울산광역시, 경상북도, 경상남도), `GANGWON_JEJU` (`강원/제주권`: 강원특별자치도, 제주특별자치도). Stored in Admin-editable `region_zones` + `sub_regions` tables.
2. **A-02 (Seat Capacity Tiers):** `SMALL` (`소극장`: `< 300`), `MEDIUM` (`중극장`: `300–999`), `LARGE` (`대극장`: `≥ 1,000`).
3. **A-03 (Map Pin Monthly Available Days — `당월 대관 가능 일수`):** For target `YYYY-MM` (default current KST month), count of calendar days (`>= today KST` in current month, or all days in future month) having `>= 1` core atomic slot (`MORNING`, `AFTERNOON`, `EVENING`) in `AVAILABLE` state. Cached in `CacheStore` and invalidated on schedule/booking writes.
4. **A-04 (Time Slots & Composite Overlap):**
   - Atomic slots: `MORNING` (`오전`, `09:00–12:00`), `AFTERNOON` (`오후`, `13:00–17:00`), `EVENING` (`야간`, `18:00–22:00`), `LATE_NIGHT_SETUP` (`심야 셋업`, `22:00–02:00`, allowed ONLY when `venue.allow_late_night_work = 1`).
   - Composite slot: `FULL_DAY` (`전일`, `09:00–22:00`) expands to atomic `{MORNING, AFTERNOON, EVENING}`. `FULL_DAY` is `OCCUPIED` if any of the 3 core atomic slots is `OCCUPIED`; booking `FULL_DAY` locks/queues all 3 atomic slots.
   - Pricing table supports all 5 slots × `{WEEKDAY, WEEKEND}` (`FULL_DAY` defaults to sum of 3 core slots if unspecified).
5. **A-05 (Unified 10-State Machine + Conditional Approval):**
   - States: `SUBMITTED` (`신청 완료`), `UNDER_REVIEW` (`서류 심사 중`), `SUPPLEMENT_REQUESTED` (`보완 대기`), `CONDITIONALLY_APPROVED` (`조건부 승인`), `APPROVED` (`승인 완료`), `CONTRACT_SIGNED` (`계약서 전자서명 완료`), `PAYMENT_PENDING` (`결제 대기`), `CONFIRMED` (`최종 확정`), `REJECTED` (`반려`), `AUTO_CANCELLED` (`기한 만료 자동 취소`), plus `CANCELLED` (`신청 취소`, planner withdrawal before confirmation).
   - `CONDITIONALLY_APPROVED` carries `conditional_terms`; Planner accepts (`ACCEPT_CONDITIONS`, optional doc upload) or Partner promotes (`APPROVE`) to `APPROVED` (which sets `payment_due_at`).
6. **A-06 (Multi-Applicant Queueing & Confirmation Lock):**
   - Multiple planners may apply for the same `(venue_id, slot_date, atomic_slot)` while status is `AVAILABLE` or `PENDING` (rejected `409` if `OCCUPIED` or same planner already has an active application for that slot).
   - Atomic monotonic `queue_number` (`1, 2, 3...`) assigned under `BEGIN IMMEDIATE`.
   - Table `confirmed_slot_locks` enforces `UNIQUE (venue_id, slot_date, time_slot)`. Upon `CONFIRMED`, lock is acquired, slot becomes `OCCUPIED`, and any remaining active competing applications covering those atomic slots are automatically transitioned to `REJECTED` with reason `"선순위 대관 최종 확정으로 인한 자동 반려"` and notified.
   - **Queue-Aware Release:** On `REJECTED`, `CANCELLED`, or `AUTO_CANCELLED`, slot reverts to `AVAILABLE` ONLY when 0 active applications remain for that `(venue_id, slot_date, atomic_slot)`; otherwise remains `PENDING`.
7. **A-07 (Planner Cancellation):** Planner may cancel (`CANCELLED`) own booking in any pre-`CONFIRMED` active state.
8. **A-08 (Korean Business-Day Auto-Expiry):** `payment_due_at` = `approved_at` + `venue.payment_deadline_business_days` (default `3`) Korean business days (skipping Sat, Sun, and `kr_holidays` rows), cutoff `23:59:59 KST`. Auto-cancel runs periodically and is also exposed at `POST /api/system/run-maintenance` (Admin or authorized trigger) for deterministic testing.
9. **A-09 (Pricing, Holidays, VAT & Deposit):** Dates in `kr_holidays` use `WEEKEND` pricing. `subtotal = base_fee + ancillary_fee`, `vat = Math.round(subtotal * 0.1)`, `total_fee = subtotal + vat`, `deposit_fee = Math.round(total_fee * 0.3)` (30% deposit or 100% full payment selectable at checkout).
10. **A-10 (Occupancy Rate & Peer Views):** Occupancy is computed over core slots (`MORNING`/`AFTERNOON`/`EVENING`) in range: `totalOccupancyPct = (occupied / total) * 100`, with `externalRentalPct` and `houseEventPct` breakdown (`0.0` if denominator is 0). Peer view comparison computes anonymized regional average across other approved venues in the same `region_zone` (never exposes competitor names; returns `insufficientPeers: true` if 0 other venues).
11. **A-11 & A-12 (Auth, Confidentiality & Exports):** Confidential uploaded docs (`공연 기획서`, contracts, etc.) stored outside public static directories (`data/uploads/`), streamed ONLY via RBAC-verified `GET /api/bookings/:id/documents/:docId` (`401`/`403`). Sensitive DB columns (`phone`, `business_reg_no`, `organizer_contact`, `signature_data`, `virtual_account_info`) encrypted with AES-256-GCM. PDF exports MUST embed a real Korean TTF font (e.g., Noto Sans KR / NanumGothic) so Hangul renders cleanly with zero tofu glyphs.
12. **A-13 (Partner Onboarding, Venue Approval & CS):** Newly registered partners start `partner_approval_status = 'PENDING'`; newly registered partner venues start `approval_status = 'PENDING'` and are hidden from public search/map/peer averages until Admin approves. Admin has full CS ticket resolution queue (`cs_inquiries`).

---

## Code Layout

```text
/home/antigravity/
├── PROJECT.md                        # Top-level architecture, contracts, milestones (Orchestrator-owned)
├── TEST_INFRA.md                     # E2E test architecture & feature inventory (E2E Track-owned)
├── TEST_READY.md                     # E2E completion signal & runner command (E2E Track-owned)
├── README.md                         # Setup, architecture, demo credentials, verification (M5)
├── package.json                      # Root scripts + workspace devDeps (M1)
├── pnpm-workspace.yaml               # Workspace packages: shared, server, client (M1)
├── tsconfig.base.json                # Shared strict TS config (M1)
├── eslint.config.mjs                 # ESLint flat config (M1)
├── vitest.config.ts                  # Vitest root config (M1)
├── playwright.config.ts              # Desktop + Mobile Playwright E2E config (E2E Track-owned)
├── data/                             # Runtime SQLite DB & RBAC-protected uploads (gitignored)
│   └── uploads/
├── shared/                           # [M1] Shared domain types, Zod schemas, workflow & business-day utils
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts
│       ├── types/                    # region.ts, venue.ts, schedule.ts, booking.ts, tourPlan.ts, user.ts, analytics.ts, admin.ts
│       ├── schemas/                  # auth.schema.ts, venue.schema.ts (Appendix 1), booking.schema.ts, tourPlan.schema.ts, admin.schema.ts
│       └── workflow/                 # bookingMachine.ts, businessDays.ts, pricing.ts, slotMath.ts
├── server/                           # Express 5 + SQLite backend
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts                  # [M1] HTTP bootstrap, maintenance interval, prod SPA static serving
│       ├── app.ts                    # [M1→M4] Express app factory (injectable db/config for tests)
│       ├── config/env.ts             # [M1] PORT, DB_PATH, UPLOAD_DIR, JWT_SECRET, ENCRYPTION_KEY
│       ├── db/
│       │   ├── connection.ts         # [M1] better-sqlite3 WAL + BEGIN IMMEDIATE transaction helper
│       │   ├── schema.sql            # [M1] Complete 17-table relational DDL + indexes + unique locks
│       │   └── seed.ts               # [M1] 5 macro-regions, 20 realistic Korean venues (incl. 청주예술의전당 대공연장), 3-role users, schedules, kr_holidays
│       ├── security/
│       │   ├── password.ts           # [M1] crypto.scrypt hashing & timing-safe verify
│       │   └── crypto.ts             # [M1] AES-256-GCM field-level encrypt/decrypt
│       ├── middleware/
│       │   ├── auth.ts               # [M1] JWT cookie/Bearer parser + requireAuth
│       │   ├── rbac.ts               # [M1] requireRole(...) + resource ownership helpers
│       │   ├── errorHandler.ts       # [M1] Uniform JSON error envelopes (400/401/403/404/409/422)
│       │   └── upload.ts             # [M3] Multer safe storage & MIME/size checks (20MB)
│       ├── adapters/
│       │   ├── cache.ts              # [M1] Redis-compatible TTL CacheStore + prefix invalidation
│       │   ├── map.ts                # [M2] Korean address geocoding & region bounds sandbox adapter
│       │   ├── esign.ts              # [M3] Modusign-compatible e-sign + SHA-256 signed PDF generator
│       │   ├── payment.ts            # [M3] PG adapter (CARD / VIRTUAL_ACCOUNT / BANK_TRANSFER)
│       │   └── notification.ts       # [M3] Multi-channel dispatcher (IN_APP/PUSH/EMAIL/ALIMTALK/SMS)
│       ├── services/
│       │   ├── auth.service.ts       # [M1] Register, login, profile, demo credentials
│       │   ├── venue.service.ts      # [M2] Regions, multi-filter search, map pins + monthly avail days, detail + view log
│       │   ├── schedule.service.ts   # [M2] Atomic/composite slot matrix, Calendar/Timeline data
│       │   ├── tourPlan.service.ts   # [M2] Tour plan CRUD, stops, live comparison + overlap/stale checks
│       │   ├── booking.service.ts    # [M3] Application create, atomic FIFO queue, 4-doc checks, 10-state transitions, queue-aware release, auto-expiry sweep
│       │   ├── contractPayment.service.ts # [M3] E-sign, PG checkout, transactional CONFIRMED slot lock & competitor auto-reject
│       │   ├── notification.service.ts    # [M3] Notification emission, inbox, read state, D-day reminders
│       │   ├── partner.service.ts    # [M4] Partner venue CRUD (Appendix 1), schedule/house-event blocking
│       │   ├── analytics.service.ts  # [M4] Planner/Partner/Admin analytics + Excel (.xlsx) & Korean-font PDF (.pdf) exports
│       │   └── admin.service.ts      # [M4] Region master CRUD, partner/venue approval, user RBAC, CS tickets
│       ├── routes/                   # Thin Express routers mapped to /api/* (owned by respective milestone)
│       └── __tests__/                # Vitest + Supertest unit & API integration suites per milestone
├── client/                           # React 19 + Vite 6 + Tailwind CSS 4 frontend
│   ├── package.json                  # [M2]
│   ├── vite.config.ts                # [M2]
│   ├── index.html                    # [M2]
│   └── src/
│       ├── main.tsx                  # [M2]
│       ├── App.tsx                   # [M2→M4] Role-aware routes & shell
│       ├── api/client.ts             # [M2] Typed fetch wrapper & auth context
│       ├── components/
│       │   ├── layout/               # [M2] TopNav, MobileNav, RoleBadge, NotificationBell (wired in M3)
│       │   ├── map/                  # [M2] KoreaRegionMap (interactive 5-region SVG + zoom + venue pins/monthly badges)
│       │   ├── venue/                # [M2] VenueCard, VenueFilterBar, VenueSpecsPanel, PricingTable
│       │   ├── schedule/             # [M2] AvailabilityCalendar, HorizontalTimeline, SlotBadge
│       │   ├── booking/              # [M3] BookingWizard, DocumentUploader, StatusStepper, ESignModal, PaymentModal
│       │   ├── partner/              # [M4] VenueRegistrationForm (App.1), ScheduleBlocker, ReviewQueuePanel
│       │   ├── admin/                # [M4] RegionMasterPanel, ApprovalQueuePanel, UserRbacPanel, CsTicketPanel
│       │   └── charts/               # [M4] OccupancyChart, PeerViewsChart, RevenueChart
│       └── pages/
│           ├── LoginPage.tsx         # [M2] Auth form + quick 3-role demo switcher
│           ├── ExplorePage.tsx       # [M2] Interactive Korea Map + Multi-Condition Search + Venue Grid
│           ├── VenueDetailPage.tsx   # [M2] Full App.1 details + Calendar/Timeline toggle + Apply CTA
│           ├── TourPlannerPage.tsx   # [M2] Multi-region comparison timeline + tour cart + conflict/stale alerts
│           ├── MyBookingsPage.tsx    # [M3] Planner booking lifecycle, supplement re-upload, e-sign, payment
│           ├── NotificationsPage.tsx # [M3] Multi-channel notification center
│           ├── PlannerAnalyticsPage.tsx # [M4] Regional rental history, active status & Excel/PDF download
│           ├── PartnerDashboardPage.tsx # [M4] My Venues, Schedule/House Events, FIFO Review Queue, Analytics
│           └── AdminDashboardPage.tsx   # [M4] Master Data, Partner/Venue Approvals, RBAC, Platform KPIs, CS
└── e2e/                              # [E2E Track-owned] Independent opaque-box Playwright + API E2E suite
    ├── helpers/
    ├── tier1-features/
    ├── tier2-boundaries/
    ├── tier3-combinations/
    └── tier4-workloads/
```

### Canonical Commands
| Purpose | Command |
|---|---|
| Install dependencies | `pnpm install` |
| Typecheck all packages | `pnpm typecheck` (`pnpm -r exec tsc --noEmit`) |
| Lint | `pnpm lint` |
| Unit & API integration tests | `pnpm test` (`vitest run`) |
| Production build | `pnpm build` |
| Start production server | `pnpm start` (`PORT=3000 node server/dist/index.js`) |
| Seed local DB | `pnpm db:seed` |
| Playwright E2E tests | `pnpm test:e2e` (`playwright test`) |

---

## Feature Inventory

Every single requirement discovered across `spec_miner_survey_1`, `spec_miner_survey_2`, and `explorer_survey_3` is mapped to an implementation milestone (zero unassigned features):

| # | ID | Feature | Description | Milestone | Source |
|---|---|---|---|---|---|
| 1 | F-01 | 대단위 권역 1차 필터링 (Macro-Region Filter) | Filter nationwide venues by 5 macro-regions (`수도권`, `충청권`, `호남권`, `영남권`, `강원/제주권`) | M2 | PRD §1 L4, §2.1 L11–12 |
| 2 | F-02 | 시/군/구 및 좌석 규모 다중 조건 검색 (Multi-Condition Search) | Combined filtering by `시/도`, `시/군/구`, seat tier (`소극장`/`중극장`/`대극장`), venue category/genre, date range availability, keyword, sorting & pagination | M2 | PRD §2.1 L13, App.1 L70, L73 |
| 3 | F-03 | 지도 기반 권역 탐색 & 당월 대관 가능 일수 핀 (Interactive Korea Map) | Interactive 5-region Korea SVG map; click region to filter/zoom; pins display `당월 대관 가능 일수` badge & quick-preview card | M2 | PRD §2.1 L15, §3.2 L52, §4 L60 |
| 4 | F-04 | 공연장 기본 정보 및 시설 규격 조회 (Venue Details & Specs) | Display Korean/English name, region/address/coords, venue type, total + floor + wheelchair seats, stage W×D×H & batten count, dressing/rehearsal rooms, lobby, parking, loading dock, freight elevator; increment view counter | M2 | PRD §2.1 L14–15, App.1 L70–77 |
| 5 | F-05 | 장비 현황 조회 및 PDF 열람/다운로드 (Equipment & PDF) | Categorized audio/lighting/video gear lists and downloadable technical rider/equipment spec PDF | M2 | PRD §2.1 L15, App.1 L78 |
| 6 | F-06 | 대관 조건 및 단가표 조회 (Pricing & Restrictions) | Weekday/weekend × slot (`전일`/`오전`/`오후`/`야간`/`심야 셋업`) base rates, ancillary facility fees (HVAC, piano tuning, special lighting, extra crew), and restriction badges (late-night, noise, fire, confetti, food) | M2 | PRD §2.1 L16, App.1 L79–81 |
| 7 | F-07 | 실시간 가용시간 캘린더/타임라인 뷰 (Calendar & Timeline View) | Responsive desktop & mobile toggle between Monthly Calendar and Horizontal-Scroll Timeline across 5 slots & 3 states (`가능`/`대기`/`점유`), showing setup-to-strike occupancy & composite `전일` overlap math | M2 | PRD §2.2 L19–21, §3.2 L53 |
| 8 | F-08 | 투어 플래너 템플릿 (Multi-Region Tour Planner) | Multi-region comparison timeline + cart-style temporary scheduling across venues/dates with overlap conflict warnings, live stale-slot alerts, estimated cost, and handoff to Rental Application | M2 | PRD §2.2 L22–23, §3.1 L47 |
| 9 | F-09 | 대관 신청서 작성 및 제출 (Rental Application Form) | Performance info, genre, host/organizer, expected audience (capacity check), 4-phase schedule (`무대 셋업`/`리허설`/`본공연`/`철수`), late-night policy guard, ancillary selection, itemized fee calculation | M3 | PRD §2.3 L26–27, App.2 L92–94 |
| 10 | F-10 | 필수 서류 첨부 및 보완 서류 재업로드 (Document Upload & Versioning) | 4 mandatory documents (`공연 기획서`, `출연진/스태프 명단`, `안전 관리 계획서`, `사업자등록증`) + versioned re-upload during `보완 대기` returning application to `서류 심사 중`, RBAC-protected streaming | M3 | PRD §2.3 L28, §4 L59, App.2 L92, L102–103 |
| 11 | F-11 | 가예약(대기) 복수 신청 및 접수 순번 관리 (Atomic FIFO Queueing) | Allow multiple planners on `가능`/`대기` slots with atomic monotonic `접수 순번` (`#1, #2...`), reject duplicate self-booking & `점유` slots (`409`), queue-aware release on rejection/expiry | M3 | PRD App.2 L115, §4 L58 |
| 12 | F-12 | 대관 심사 상태 트래킹 및 승인/반려/보완/조건부 승인 (10-State Workflow) | Full state machine (`신청 완료`→`서류 심사 중`↔`보완 대기`→`조건부 승인`/`승인 완료`/`반려`→`계약서 전자서명`→`결제 대기`→`최종 확정`/`자동 취소`/`취소`) with mandatory reason enforcement & audit log | M3 | PRD §2.3 L29–31, §3.1 L48, App.2 L90–116 |
| 13 | F-13 | 계약서 전자서명 연동 (E-Contract & E-Signature) | Modusign-compatible sandbox e-signature flow generating immutable SHA-256 hashed signed contract PDF after approval | M3 | PRD §2.3 L30, §4 L60, App.2 L108 |
| 14 | F-14 | 보증금/대관료 PG 결제 및 최종 확정 락 (PG Payment & Slot Lock) | PG checkout (`CARD`/`VIRTUAL_ACCOUNT`/`BANK_TRANSFER`) with idempotency; atomic `confirmed_slot_locks` unique constraint guarantees single `최종 확정` (`점유`), auto-rejects competing queued apps | M3 | PRD §2.3 L30, §4 L60, App.2 L108–110 |
| 15 | F-15 | 기한 만료 자동 취소 (Korean Business-Day Auto-Expiry) | Idempotent scheduler + maintenance endpoint auto-cancelling unpaid/unsigned `승인 완료` bookings after N Korean business days (default 3, excluding weekends & `kr_holidays`) with queue-aware slot release | M3 | PRD App.2 L116 |
| 16 | F-16 | 멀티채널 실시간 알림 (Push / Email / AlimTalk-SMS) | Event-driven notifications (submission, status change, supplement request/re-upload, deadline reminder, confirmation, auto-cancel, D-day pre-event) persisted to In-App center + channel delivery logs | M3 | PRD §2.4 L34–35, §4 L60, App.2 L93–110 |
| 17 | F-17 | 공연 기획자 대관 현황 및 정산 내역 다운로드 (Planner Dashboard & Excel/PDF Export) | Regional rental history, active booking stage tracker, and downloadable UTF-8 Korean `.xlsx` & Korean-font `.pdf` settlement reports scoped strictly to authenticated planner | M4 | PRD §2.4 L37, §3.1 L47 |
| 18 | F-18 | 공연장 등록/수정 및 장비·단가 관리 (Partner Venue CRUD — Appendix 1) | Full 12-section Appendix 1 partner registration/edit form (10 required vs 2 optional sections), address geocoding, equipment PDF upload, base/ancillary rates, restrictions; enters admin approval queue | M4 | PRD §3.1 L48, App.1 L64–81 |
| 19 | F-19 | 공연장 가용 일정 및 자체 기획공연 관리 (Partner Schedule Blocking) | Block/open venue date×slot for `자체 기획공연` (`HOUSE_EVENT`) or `MAINTENANCE`; `409` guard against `CONFIRMED` bookings; warning on `PENDING` apps | M4 | PRD §2.2 L21, §3.1 L48 |
| 20 | F-20 | 공연장 운영자 통계 대시보드 및 정산 조회 (Partner Analytics) | Occupancy rate (`%` Total vs External, zero-safe), anonymized regional peer view-count trend (sparse-peer safe), base vs ancillary revenue split, and settlement history | M4 | PRD §2.4 L38, §3.1 L48 |
| 21 | F-21 | 전국 권역·공연장 마스터 데이터 & 파트너 입점 승인 (Admin Master & Approvals) | Manage macro-region/sub-region taxonomy (active-venue delete guard `409`), nationwide venue master CRUD, and partner onboarding / venue listing approval queue | M4 | PRD §3.1 L49 |
| 22 | F-22 | 사용자 권한 관리, 플랫폼 전체 통계 및 CS 관리 (Admin RBAC, KPIs & CS) | User role management (last-admin self-demotion guard `400`), nationwide platform KPIs by macro-region, and CS inquiry ticket queue (`OPEN`/`IN_PROGRESS`/`RESOLVED`) | M4 | PRD §3.1 L44–49 |
| 23 | F-23 | 인증, RBAC 인가 및 민감 데이터 암호화 (Auth, RBAC & Field Encryption) | `scrypt` auth, JWT HTTP-only cookies + Bearer header, 3-role RBAC (`PLANNER`/`PARTNER`/`ADMIN`), cross-tenant IDOR protection (`403`), AES-256-GCM DB field encryption, RBAC-gated confidential docs | M1 (core) + M3/M4 (resource enforcement) | PRD §3.1 L44–49, §4 L59 |
| 24 | F-24 | 캐싱 및 동시성 제어 (Caching & Open-Season Concurrency) | Redis-compatible TTL `CacheStore` with write invalidation for search/map/availability; SQLite WAL + `BEGIN IMMEDIATE` atomic queue numbering & double-confirmation prevention | M1 (infra) + M2/M3 (wired) + M5 (load/race E2E) | PRD §4 L58 |

---

## Milestones

| # | Name | Scope | Dependencies | Sub-Orch Conv ID | Status |
|---|---|---|---|---|---|
| E2E | E2E Testing Track (`e2e_orch_1`) | Independent opaque-box E2E infrastructure (`TEST_INFRA.md`, `playwright.config.ts`) & Tier 1–4 Playwright/API suite covering F-01..F-24; publishes `TEST_READY.md` | none (uses `PROJECT.md` contracts) | `b2a6c102386a745779c8f2f16af7a93a` | IN_PROGRESS |
| M1 | Foundation, Schema, Security & Seed Data | Monorepo setup, `shared/` contracts/workflow/business-days, SQLite 17-table DDL + WAL/tx, Auth/JWT/RBAC, AES-256-GCM crypto, TTL `CacheStore`, 20-venue nationwide seed, core unit/API tests | none | `7a699b7f503ab7bf2a59beb1b45d790d` | IN_PROGRESS |
| M2 | Venue Discovery, Interactive Map, Calendar/Timeline & Tour Planner | Region/Venue search/map/detail/availability APIs, Tour Planner APIs, responsive React shell, 5-region Korea SVG Map, Venue Detail (App.1), Calendar↔Timeline UI, Tour Planner UI | M1 | [TBD] | PLANNED |
| M3 | Rental Application, Uploads, 10-State Workflow, E-Sign, PG & Notifications | Booking creation, 4 mandatory docs + supplement versioning, atomic FIFO queue, 10-state transition API, E-Sign & PG adapters + `confirmed_slot_locks`, 3-business-day auto-expiry, multi-channel notifications, Planner booking UI | M2 | [TBD] | PLANNED |
| M4 | Partner Portal, Admin Portal, Analytics & Excel/PDF Exports | Partner App.1 venue CRUD, schedule/house-event blocker, FIFO review queue UI, Partner/Planner/Admin analytics dashboards, Korean UTF-8 `.xlsx` & `.pdf` exports, Admin master data/approvals/RBAC/CS | M3 | [TBD] | PLANNED |
| M5 | Final Milestone — E2E Pass (Tiers 1–4) & Adversarial Hardening (Tier 5) | Phase 1: Pass 100% of `TEST_READY.md` Tiers 1→2→3→4 sequentially; Phase 2: White-box Adversarial Challenger Tier-5 loop; whole-project Forensic Audit & README | M4 + `TEST_READY.md` | [TBD] | PLANNED |

---

## Interface Contracts

### 1. Authentication & Demo Accounts (Seeded in M1, Used by UI & E2E)
- Auth transport: HTTP-only cookie `auth_token` (set on login/register) AND optional `Authorization: Bearer <token>` header.
- Seeded demo accounts (password for all demo accounts: `Demo1234!`):
  - Planner 1: `planner1@demo.kr` (role `PLANNER`, org `서울문화기획`)
  - Planner 2: `planner2@demo.kr` (role `PLANNER`, org `전국투어프로덕션`)
  - Partner 1 (Approved): `partner1@demo.kr` (role `PARTNER`, `partner_approval_status: 'APPROVED'`, owns `청주예술의전당 대공연장` + Chungcheong/Capital venues)
  - Partner 2 (Approved): `partner2@demo.kr` (role `PARTNER`, `partner_approval_status: 'APPROVED'`, owns Honam/Yeongnam/Gangwon-Jeju venues)
  - Partner 3 (Pending): `partner_pending@demo.kr` (role `PARTNER`, `partner_approval_status: 'PENDING'`)
  - Admin: `admin@demo.kr` (role `ADMIN`)

### 2. Core REST API Endpoints (`/api/*`)
All responses use JSON (`{ data, ... }` or direct payload documented below; errors use `{ error: { code, message, details? } }`).

- **Health & System:**
  - `GET /api/health` → `200 { status: "ok", db: "ok", timestamp }`
  - `POST /api/system/run-maintenance` (Admin or `X-Maintenance-Key` header in test mode) → triggers auto-expiry sweep + D-day reminder check, returns `{ expiredCount, dDayRemindersSent }`
- **Auth (`M1`):**
  - `POST /api/auth/register` (`{ email, password, name, role: 'PLANNER'|'PARTNER', organization?, phone?, businessRegNo? }`) → `201 { user, token }`
  - `POST /api/auth/login` (`{ email, password }`) → `200 { user, token }` (sets `auth_token` cookie)
  - `POST /api/auth/logout` → `200 { ok: true }`
  - `GET /api/auth/me` → `200 { user }` (or `401`)
- **Regions & Venues (`M2`):**
  - `GET /api/regions` → `200 { regions: RegionZoneWithSubRegions[] }`
  - `GET /api/venues` (query: `region`, `sido`, `sigungu`, `seatTier` [comma/multi: `SMALL,MEDIUM,LARGE`], `venueType`, `dateFrom`, `dateTo`, `q`, `month`, `sort`, `page`, `limit`) → `200 { items, total, page, limit }`
  - `GET /api/venues/map` (query: `region`, `seatTier`, `venueType`, `q`, `month` [default current `YYYY-MM`], optional bbox `neLat,neLng,swLat,swLng`) → `200 { month, regionSummary: [{ code, nameKo, venueCount, totalAvailableDays }], pins: [{ id, nameKo, regionCode, subRegion, seatTier, totalSeats, lat, lng, monthlyAvailableDays, minBaseFeeKrw }] }`
  - `GET /api/venues/:id` → `200 { venue }` (includes full Appendix 1 fields, equipment list, baseRates, ancillaryFees, restrictions; increments `venue_daily_views`!)
  - `GET /api/venues/:id/equipment-pdf` → streams equipment spec PDF (`404` if not registered)
  - `GET /api/venues/:id/availability` (query: `from=YYYY-MM-DD`, `to=YYYY-MM-DD`) → `200 { venueId, from, to, allowLateNightWork, days: [{ date, slots: { MORNING, AFTERNOON, EVENING, LATE_NIGHT_SETUP, FULL_DAY } }] }` where each slot has `{ status: 'AVAILABLE'|'PENDING'|'OCCUPIED', blockSource, blockTitle?, queueCount, phases?: [...] }`
- **Tour Planner (`M2`):**
  - `GET /api/tour-plans`, `POST /api/tour-plans` (`{ title, description? }`) → `200/201`
  - `GET /api/tour-plans/:id`, `PATCH /api/tour-plans/:id`, `DELETE /api/tour-plans/:id`
  - `POST /api/tour-plans/:id/stops` (`{ venueId, slotDate, timeSlot, notes? }`), `DELETE /api/tour-plans/:id/stops/:stopId`
  - `GET /api/tour-plans/:id/compare` → `200 { plan, stops, venues, dates, grid, conflicts: [...], unavailableStops: [...], estimatedTotalKrw }`
- **Bookings, Documents, Workflow, E-Sign & Payment (`M3`):**
  - `POST /api/bookings` (`PLANNER` only) — JSON or multipart creating application (`venueId, performanceTitle, performanceGenre, hostOrg, organizerOrg, organizerContact, expectedAudienceCount, slots: [{ slotDate, timeSlot }], scheduleSegments: [{ phase, startDatetime, endDatetime, notes? }], ancillaryItems?: [{ feeId, quantity }]`). Also supports attaching the 4 mandatory docs during creation OR uploading them before finalizing submission; if mandatory docs are missing on submission, returns `422` identifying exact missing `docType`s! Returns `201 { booking, queueNumbers }`.
  - `GET /api/bookings` (role-scoped: `PLANNER` own, `PARTNER` own venues sorted by `queue_number ASC`, `ADMIN` all; filters: `status`, `venueId`, `region`)
  - `GET /api/bookings/:id` (strict RBAC: owner planner, venue partner, or admin → else `403`)
  - `POST /api/bookings/:id/documents` (multipart `file` + `docType` in `PERFORMANCE_PROPOSAL|CAST_STAFF_ROSTER|SAFETY_PLAN|BUSINESS_REG_CERT|SUPPLEMENT`; re-upload during `SUPPLEMENT_REQUESTED` with `supplementNote` auto-transitions to `UNDER_REVIEW` and notifies partner!)
  - `GET /api/bookings/:id/documents/:docId` (RBAC-verified file stream — `401`/`403` for unauthorized!)
  - `POST /api/bookings/:id/transition` (`{ action, reason?, conditions?, paymentDeadlineBusinessDays? }`):
    - Partner actions: `START_REVIEW`, `REQUEST_SUPPLEMENT` (reason required → `422` if empty), `CONDITIONAL_APPROVE` (conditions required), `APPROVE`, `REJECT` (reason required → `422` if empty)
    - Planner actions: `ACCEPT_CONDITIONS`, `CANCEL`
  - `POST /api/bookings/:id/contract/sign` (`PLANNER` own booking in `APPROVED` → signs e-contract, stores SHA-256 hash & signed PDF, transitions to `CONTRACT_SIGNED`)
  - `GET /api/bookings/:id/contract/pdf` (RBAC-verified signed contract PDF download)
  - `POST /api/bookings/:id/payments` (`PLANNER` own booking in `CONTRACT_SIGNED` or `PAYMENT_PENDING`; `{ method: 'CARD'|'VIRTUAL_ACCOUNT'|'BANK_TRANSFER', paymentType: 'DEPOSIT'|'FULL', idempotencyKey? }`; verifies/completes sandbox PG payment, atomically locks `confirmed_slot_locks`, transitions to `CONFIRMED`, marks slots `OCCUPIED`, auto-rejects competing queued apps)
  - `GET /api/notifications`, `PATCH /api/notifications/:id/read`, `POST /api/notifications/read-all`
- **Partner Portal (`M4`):**
  - `GET /api/partner/venues`, `POST /api/partner/venues` (full Appendix 1 payload, enforces 10 required sections, optional loading/parking & equipment), `PUT /api/partner/venues/:id` (owner only → `403` otherwise)
  - `POST /api/partner/venues/:id/equipment-pdf` (PDF upload, owner only)
  - `PUT /api/partner/venues/:id/schedules` (`{ date, timeSlot, blockType: 'OPEN'|'HOUSE_EVENT'|'MAINTENANCE', title? }` — `409` if `CONFIRMED` booking exists; warns/guards on `PENDING`)
  - `GET /api/partner/analytics` (query: `venueId`, `from`, `to`) → `{ occupancy: { totalPct, externalRentalPct, houseEventPct, occupiedSlots, totalSlots }, peerViews: { venueDaily, regionalAvgDaily, peerCount, insufficientPeers }, revenue: { baseFeeKrw, ancillaryFeeKrw, vatKrw, totalKrw, settlements } }`
- **Planner Analytics & Exports (`M4`):**
  - `GET /api/planner/analytics` (query: `from`, `to`, `region`, `status`) → `{ byRegion, activeBookings, totalPaidKrw, settlements }`
  - `GET /api/planner/analytics/export?format=xlsx|pdf` → streams binary `.xlsx` (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`) or `.pdf` (`application/pdf`) with UTF-8 Korean text & embedded Korean font!
- **Admin Portal (`M4`):**
  - `GET/POST/PUT/DELETE /api/admin/regions` (`DELETE` returns `409` if active venues reference it)
  - `GET /api/admin/partners`, `PATCH /api/admin/partners/:id/approval` (`{ status: 'APPROVED'|'REJECTED', reason? }`)
  - `GET /api/admin/venues`, `PATCH /api/admin/venues/:id/approval` (`{ status: 'APPROVED'|'REJECTED'|'SUSPENDED', reason? }`), `PUT /api/admin/venues/:id`
  - `GET /api/admin/users`, `PATCH /api/admin/users/:id/role` (`{ role }` — `400` if demoting last admin)
  - `GET /api/admin/analytics` → platform-wide KPIs by macro-region
  - `GET/POST /api/cs-tickets` (any authenticated user creates/views own; Admin views all), `PATCH /api/admin/cs-tickets/:id` (`{ status, adminReply }`)

### 3. Stable Frontend `data-testid` Conventions (Shared Contract for M2–M4 UI & E2E Track)
- Navigation: `nav-explore`, `nav-tour-planner`, `nav-bookings`, `nav-planner-analytics`, `nav-partner`, `nav-admin`, `nav-notifications`, `nav-login`, `nav-logout`
- Login: `login-email`, `login-password`, `login-submit`, `demo-login-planner1`, `demo-login-planner2`, `demo-login-partner1`, `demo-login-partner2`, `demo-login-admin`
- Explore / Map: `korea-region-map`, `map-region-CAPITAL`, `map-region-CHUNGCHEONG`, `map-region-HONAM`, `map-region-YEONGNAM`, `map-region-GANGWON_JEJU`, `map-pin-<venueId>`, `filter-region`, `filter-sigungu`, `filter-seat-tier`, `filter-search-input`, `venue-card-<venueId>`
- Venue Detail & Schedule: `view-toggle-calendar`, `view-toggle-timeline`, `availability-calendar`, `availability-timeline`, `slot-cell-<date>-<slot>`, `btn-add-to-tour`, `btn-apply-booking`
- Tour Planner: `tour-plan-list`, `tour-comparison-grid`, `tour-conflict-banner`, `tour-stale-alert`
- Booking / Workflow: `booking-wizard`, `booking-submit`, `booking-status-badge`, `booking-queue-badge`, `btn-esign-open`, `btn-esign-confirm`, `btn-pay-open`, `btn-pay-confirm`, `btn-export-xlsx`, `btn-export-pdf`
- Partner / Admin: `partner-venue-form`, `partner-schedule-blocker`, `partner-review-queue`, `admin-partner-approvals`, `admin-region-master`, `admin-cs-tickets`
