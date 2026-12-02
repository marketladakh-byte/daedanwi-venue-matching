# E2E Test Infrastructure — 대단위전국매칭 (Nationwide Macro-Region Venue Platform)

> **Owner:** E2E Testing Track (`e2e_orch_1`)  
> **Authoritative Spec Contract:** `/home/antigravity/PROJECT.md` (Architecture, Locked Decisions `A-01..A-13`, Feature Inventory `F-01..F-24`, Interface Contracts `§§1–3`) & `/home/antigravity/.agents/teamwork/ORIGINAL_REQUEST.md`

---

## 1. Test Philosophy

1. **Strict Opaque-Box & Requirement-Driven Testing:**
   - Every test in `e2e/` is derived exclusively from user-facing specifications (`PROJECT.md`, PRD `§1–§4`, Appendix 1 & Appendix 2, Edge Cases `EC-01..EC-20`, Acceptance Criteria `AC-01..AC-13`) and the public contracts in `PROJECT.md § Interface Contracts` (REST `/api/*`, 6 seeded demo accounts, and `data-testid` conventions).
   - **Zero Internal Coupling:** Files under `playwright.config.ts` and `e2e/**` NEVER import from `shared/`, `server/`, or `client/`, NEVER touch SQLite files directly, and NEVER depend on private helper functions or uncontracted CSS selectors. Every module imports ONLY `@playwright/test` and Node.js 22 built-in modules (`node:os`, `node:fs`, `node:path`, `node:crypto`, `node:zlib`, `node:buffer`).
2. **Zero-Tautology Guarantee:**
   - Every test asserts concrete, observable domain outcomes: HTTP status codes, JSON contract invariants, subsequent `GET` persistence, slot state transitions (`AVAILABLE` / `PENDING` / `OCCUPIED`), monotonic FIFO queue numbers, atomic single-winner confirmation locks, binary `.xlsx` OOXML UTF-8 Korean contents, binary `.pdf` structure & embedded Korean font descriptors, DOM `data-testid` visibility & text, mobile horizontal-overflow absence, and strict RBAC/IDOR `401`/`403` isolation.
   - **Zero** `test.skip`, `test.fixme`, `test.only`, empty bodies, or tautological assertions.
3. **Clean-Room Isolation & Reproducibility:**
   - By default, Playwright spawns an isolated server instance (`node server/dist/index.js`) on `E2E_PORT` (default `3100`) backed by a fresh OS temporary SQLite database (`DB_PATH`) and protected upload folder (`UPLOAD_DIR`) inside `os.tmpdir()/daedanwi-e2e-<runId>`.
   - `e2e/globalTeardown.ts` removes the temporary directory automatically upon run completion (unless `E2E_KEEP_TMP=1` or external `E2E_BASE_URL` mode is active).
   - Running `playwright test --list` has **zero filesystem side effects** (directories are created lazily inside `webServer.command`, never at config module load time).
   - All write tests allocate strictly disjoint future dates/windows via `e2e/helpers/slotAllocator.ts` or create fresh isolated users/venues so tests never pollute one another.

---

## 2. Complete Feature Inventory & 4-Tier Coverage Matrix (`F-01`..`F-24`)

All 24 features from `PROJECT.md § Feature Inventory` are mapped across all 4 tiers and cross-referenced to `EC-01..EC-20` and `AC-01..AC-13`:

| ID | Feature | Tier 1 (`e2e/tier1-features/`, `>=5`/area) | Tier 2 (`e2e/tier2-boundaries/`, `>=5`/area + EC) | Tier 3 (`e2e/tier3-combinations/`, `>=24`) | Tier 4 (`e2e/tier4-workloads/`, `>=12` + AC) |
|---|---|---|---|---|---|
| **F-01** | 대단위 권역 1차 필터링 (5 Macro-Regions) | All 5 zones (`CAPITAL`, `CHUNGCHEONG`, `HONAM`, `YEONGNAM`, `GANGWON_JEJU`) return scoped venues, 17 시/도 sub-regions, partition completeness | Invalid region code (`400`/`422`), empty/case mismatch, unapproved venues excluded (`EC-19`) | Region filter + Map drilldown + Tour Planner multi-region | `AC-01`, `AC-02` |
| **F-02** | 시/군/구 및 좌석 규모 다중 조건 검색 | `sido`/`sigungu`, `seatTier` (`SMALL`/`MEDIUM`/`LARGE` & multi-select), `venueType`, `dateFrom..dateTo`, `q`, `sort`, `page`/`limit` | Inverted dates (`dateFrom > dateTo`), invalid enums, seat cutoffs (`299`/`300`/`999`/`1000`), SQLi/XSS query sanitization, page overflow | Multi-filter search + cache invalidation after booking confirmation & suspension | `AC-01` |
| **F-03** | 지도 기반 권역 탐색 & 당월 대관 가능 일수 핀 | `GET /api/venues/map` `regionSummary` & `pins` (`monthlyAvailableDays`), desktop SVG map click drilldown & pin card | Out-of-bounds bbox → empty pins, invalid `month` format, unapproved partner venue excluded (`EC-19`) | Confirming `FULL_DAY` or blocking all 3 slots in current KST month decrements `monthlyAvailableDays` by 1 + cache invalidation (`F-24`) | `AC-02` |
| **F-04** | 공연장 기본 정보 및 시설 규격 조회 | Full Appendix 1 fields (`청주예술의전당 대공연장` 1,493 seats, 1층 980 / 2층 513, wheelchair 16, stage 18×16×22, battens, facilities) + view counter increment | Non-existent venue (`404`), unapproved venue (`404`/`403` for public/planner), invalid ID format | Venue view increment reflects in Partner Peer Views analytics (`F-20`) | `AC-01`, `AC-12` |
| **F-05** | 장비 현황 조회 및 PDF 열람/다운로드 | Categorized audio/lighting/video gear + `GET /api/venues/:id/equipment-pdf` (`application/pdf`, `%PDF-`) & replacement | Venue without PDF (`404`), non-PDF upload rejected, non-owner upload (`403`, `EC-18`), oversized file rejected | Partner uploads equipment PDF (`F-18`) → Admin approves → Planner downloads updated PDF | `AC-01`, `AC-10` |
| **F-06** | 대관 조건 및 단가표 조회 | Weekday/weekend × 5 slots base rates, ancillary fees, restriction badges (`allowLateNightWork`, noise, fire, confetti, food) | Holiday date billed at `WEEKEND` rate, `FULL_DAY` pricing rollup, negative/zero price guards | Holiday (`2027-05-05` 어린이날) vs normal weekday (`2027-05-06`) itemized fee math + VAT 10% + 30% deposit | `AC-01`, `AC-08` |
| **F-07** | 실시간 가용시간 캘린더/타임라인 뷰 | `GET /api/venues/:id/availability` across 5 slots & 3 states (`AVAILABLE`/`PENDING`/`OCCUPIED`), setup-to-strike phases, desktop & mobile Calendar↔Timeline toggle | Inverted span or >366-day span, composite `FULL_DAY` vs atomic `AFTERNOON` overlap (`EC-08`), past dates non-bookable | Desktop (`1280×800`) + Mobile (`390×844`) Calendar↔Timeline parity & Partner blocker UI sync | `AC-03` |
| **F-08** | 투어 플래너 템플릿 (Multi-Region Tour Planner) | Create/list/get/update/delete tour plans, add/remove multi-region stops, `/compare` grid & `estimatedTotalKrw` | Same-date overlap conflict warning (`EC-14`), stale `OCCUPIED` stop alert (`EC-13`), cross-planner IDOR (`403`, `EC-18`) | Multi-region conflict resolution + live stale-slot detection after competing confirmation + Booking handoff | `AC-04` |
| **F-09** | 대관 신청서 작성 및 제출 | Create booking with 4-phase schedule (`SETUP`/`REHEARSAL`/`PERFORMANCE`/`STRIKE`), ancillary items, `LATE_NIGHT_SETUP` & `FULL_DAY`, fee math | Missing required fields, `LATE_NIGHT_SETUP` on disallowed venue (`422`, `EC-09`), `expectedAudienceCount > totalSeats` (`EC-10`), `OCCUPIED` slot (`409`, `EC-03`), reversed phases | Partner toggles `allowLateNightWork` ↔ Planner booking enforcement; Tour Planner handoff | `AC-05` |
| **F-10** | 필수 서류 첨부 및 보완 서류 재업로드 | Upload 4 mandatory docs (`PERFORMANCE_PROPOSAL`, `CAST_STAFF_ROSTER`, `SAFETY_PLAN`, `BUSINESS_REG_CERT`), RBAC streaming download, supplement re-upload | Missing any 1 of 4 docs (`422` listing missing `docType`, `EC-11`), re-upload outside `SUPPLEMENT_REQUESTED` (`409`), bad MIME/oversize, unauthorized download (`401`/`403`, `EC-18`) | Multi-round supplement loop (`v1`→`v2`→`v3`, `EC-12`) returning `SUPPLEMENT_REQUESTED`→`UNDER_REVIEW` with distinct SHA-256 versions | `AC-05`, `AC-07`, `AC-13` |
| **F-11** | 가예약(대기) 복수 신청 및 접수 순번 관리 | Multiple planners queue on same `(venue, date, slot)` receiving monotonic `#1, #2, #3`; partner list sorted `queue_number ASC`; queue-aware release | Same planner duplicate active booking (`409`, `EC-02`), booking on `OCCUPIED` slot (`409`, `EC-03`), queue-aware release (`EC-04`), burst queueing (`EC-01`) | 14-planner peak open-season burst (`Promise.all`, `EC-01`) + queue-aware release + auto-rejection on `#1` confirm | `AC-06` |
| **F-12** | 대관 심사 10-State 워크플로우 | Full transitions: `START_REVIEW`, `REQUEST_SUPPLEMENT`, `CONDITIONAL_APPROVE` + `ACCEPT_CONDITIONS`, `APPROVE`, `REJECT`, `CANCEL`, audit history | Empty reason on `REJECT`/`REQUEST_SUPPLEMENT` (`422`, `EC-20`), empty conditions (`422`), invalid state jump (`409`), wrong role/partner (`403`) | Conditional approval → acceptance → approval → e-sign → payment + competing queue auto-rejection | `AC-06`, `AC-07`, `AC-08` |
| **F-13** | 계약서 전자서명 연동 | `POST /api/bookings/:id/contract/sign` in `APPROVED` → `CONTRACT_SIGNED`, 64-char hex SHA-256 hash, `GET /contract/pdf` valid PDF for owner/partner/admin | Sign before `APPROVED` (`409`), double-sign (`409`), non-owner sign/download (`403`, `EC-18`), anonymous (`401`) | Cross-role 6-actor access matrix for confidential docs & signed contract PDF (cookie + Bearer) | `AC-08`, `AC-13` |
| **F-14** | 보증금/대관료 PG 결제 및 최종 확정 락 | `POST /api/bookings/:id/payments` across `CARD`, `VIRTUAL_ACCOUNT`, `BANK_TRANSFER` (`DEPOSIT` 30% & `FULL` 100%) → `CONFIRMED` + `OCCUPIED` + idempotency + competing auto-reject | Pay before `CONTRACT_SIGNED` (`409`), concurrent double-confirmation race (`409` + single lock, `EC-05`), expiry race (`EC-06`), cross-tenant pay (`403`) | Simultaneous confirmation race (`Promise.all`, `EC-05`) + `FULL_DAY` vs `AFTERNOON` cross-booking lock (`EC-08`) | `AC-08` |
| **F-15** | 기한 만료 자동 취소 (Korean Business-Day) | `paymentDueAt` +3/+5 Korean business days (`23:59:59 KST`), `POST /api/system/run-maintenance` sweep, `AUTO_CANCELLED` + slot release + idempotency | Unauthorized maintenance trigger (`401`/`403`), weekend & Korean holiday 3-business-day calculation (`EC-07`), queue-aware release on expiry (`EC-04`), expiry vs payment race (`EC-06`) | Overdue `#1` auto-cancelled while `#2` stays queued (`PENDING`) + confirmed bookings untouched | `AC-09` |
| **F-16** | 멀티채널 실시간 알림 (In-App/Push/Email/AlimTalk) | Notifications created on submit, status change, supplement re-upload, confirmation, auto-cancel; `GET /api/notifications`, `PATCH /:id/read`, `POST /read-all` | Anonymous (`401`), cross-user notification read (`403`/`404`, `EC-18`), nonexistent ID (`404`), tenant isolation, idempotent read-all | Cross-role Notification Bell & Inbox UI live propagation (Submit → Partner → Approve → Planner) | `AC-05`, `AC-07`, `AC-08`, `AC-09` |
| **F-17** | 공연 기획자 대관 현황 및 Excel/PDF 정산 내역 다운로드 | `GET /api/planner/analytics` (`byRegion`, `activeBookings`, `totalPaidKrw`, `settlements`), `.xlsx` & `.pdf` binary exports, strict tenant scoping | Unsupported/missing format, inverted dates, empty dataset valid `.xlsx`/`.pdf` (`EC-17`), Korean + XML special chars (`EC-17`), unauthorized (`401`/`403`, `EC-18`) | Confirmed booking reflected in Planner Analytics + pure-Node `.xlsx`/`.pdf` binary validation & cross-planner isolation | `AC-11` |
| **F-18** | 공연장 등록/수정 및 장비·단가 관리 (Partner Appendix 1) | `GET/POST/PUT /api/partner/venues` with full 12-section Appendix 1 payload, optional loading/equipment omit, equipment PDF upload, base/ancillary rates | Missing any required Appendix 1 section, negative/zero seats/dims or invalid coords, pending partner/venue hidden (`EC-19`), cross-tenant edit (`403`, `EC-18`), seat tier boundaries (`299/300/999/1000`) | Fresh partner onboarding → Appendix 1 venue creation → hidden until Admin approves → public discovery & booking | `AC-10` |
| **F-19** | 공연장 가용 일정 및 자체 기획공연 관리 | `PUT /api/partner/venues/:id/schedules` for `HOUSE_EVENT`, `MAINTENANCE`, and re-`OPEN` | Block or re-open on `CONFIRMED` slot (`409`, `EC-15`), block on `PENDING` slot guard/warning (`EC-15`), invalid enum/date, cross-tenant (`403`, `EC-18`) | Partner `HOUSE_EVENT`/`MAINTENANCE` blocking → Map `monthlyAvailableDays` cache invalidation + Planner `409` + UI sync | `AC-10`, `AC-12` |
| **F-20** | 공연장 운영자 통계 대시보드 및 정산 조회 | `GET /api/partner/analytics` returning `occupancy` (`totalPct`, `externalRentalPct`, `houseEventPct`), `peerViews`, `revenue` (`base`, `ancillary`, `vat`, `total`) | Zero-denominator occupancy returns `0.0` (`EC-16`), sparse peer returns `insufficientPeers: true` without leaking competitor names (`EC-16`), unapproved venues excluded (`EC-19`), cross-tenant (`403`, `EC-18`) | Detail views + confirmed booking + house event → real-time Partner Analytics occupancy, anonymized peer views & revenue split | `AC-12` |
| **F-21** | 전국 권역·공연장 마스터 데이터 & 파트너 입점 승인 | Admin `GET/POST/PUT/DELETE /api/admin/regions`, partner approval (`PATCH /api/admin/partners/:id/approval`), venue approval (`PATCH /api/admin/venues/:id/approval`) | Delete region with active venues (`409`), duplicate region code, invalid status enums, non-admin (`401`/`403`), rejected/suspended hidden (`EC-19`) | Partner & venue approval pipeline + `SUSPENDED`/re-`APPROVED` immediate Search & Map cache invalidation | `AC-10`, `AC-13` |
| **F-22** | 사용자 권한 관리, 플랫폼 전체 통계 및 CS 관리 | Admin `GET /api/admin/users`, `PATCH /:id/role`, `GET /api/admin/analytics`, `GET/POST /api/cs-tickets`, `PATCH /api/admin/cs-tickets/:id` | Last-admin self-demotion guard (`400`), invalid role, empty CS ticket, non-admin (`401`/`403`), cross-planner CS ticket isolation (`EC-18`) | Planner opens CS ticket → Admin resolves with reply → Planner sees `RESOLVED`; Admin 5-region KPIs | `AC-13` |
| **F-23** | 인증, RBAC 인가 및 민감 데이터 암호화 | `register`, `login` (HTTP-only cookie + Bearer token), `me`, `logout`, 3-role RBAC across all portals, RBAC-gated docs & contracts | All protected endpoints anonymous (`401`), bad creds/tampered JWT (`401`), `role:'ADMIN'` self-register blocked, duplicate email (`409`), cross-role & IDOR (`403`, `EC-18`), `/uploads/` static probe (`404`) | 6-actor confidential document & contract PDF RBAC matrix + full Admin governance & IDOR security sweep | `AC-13` |
| **F-24** | 캐싱 및 동시성 제어 (Caching & Open-Season Concurrency) | Search/map/availability consistency after mutations (cache invalidation), atomic queue sequencing, confirmed slot lock | 15-planner burst (`EC-01`), double-confirmation race (`EC-05`), cancel/suspend/rate-edit cache invalidation, mixed concurrent reads+writes | Cross-endpoint cache invalidation (`venues` + `map` + `availability`) + 12–14 planner peak open-season burst | `AC-02`, `AC-06`, `AC-08` |

---

## 3. Test Architecture

### 3.1 Directory Layout

```text
/home/antigravity/
├── playwright.config.ts              # 3 mutually exclusive projects (api / desktop / mobile) + isolated webServer
├── TEST_INFRA.md                     # This document — philosophy, 24-feature matrix, architecture, thresholds
├── TEST_READY.md                     # Published ONLY after Verification Wave + Forensic Auditor CLEAN
└── e2e/
    ├── tsconfig.json                 # Standalone strict TypeScript check config (isolated from pnpm-workspace)
    ├── globalTeardown.ts             # Safe OS tmpdir cleanup for isolated DB_PATH & UPLOAD_DIR
    ├── helpers/
    │   ├── constants.ts              # Seeded demo accounts (Demo1234!), 5 regions, slot/doc enums, contracted TEST_IDS
    │   ├── slotAllocator.ts          # Harmonized 100% disjoint tier date partitions + Korean holiday/business-day math
    │   ├── exportValidators.ts       # Pure Node.js (node:zlib + Buffer) .xlsx OOXML extractor & .pdf Korean font validator
    │   ├── fixtures.ts               # In-memory PDF/PNG/DOCX generators, Appendix 1 venue & 4-phase booking builders
    │   ├── api.ts                    # Typed Playwright APIRequestContext client (Cookie & Bearer) covering all /api/*
    │   └── ui.ts                     # Playwright Page helpers strictly using PROJECT.md § Interface Contracts § 3 testids
    ├── tier1-features/               # Isolated happy-path tests covering F-01..F-24 (target: 125 tests, min >= 120)
    ├── tier2-boundaries/             # Boundary, negative, security & EC-01..EC-20 tests (target: 128 tests, min >= 120)
    ├── tier3-combinations/           # Pairwise, concurrency, multi-round & responsive UI pairs (target: 28 tests, min >= 24)
    └── tier4-workloads/              # End-to-end Playwright browser+API journeys covering AC-01..AC-13 (target: 14 tests, min >= 12)
```

### 3.2 Mutually Exclusive Playwright Projects (Zero Duplicate Counting)

`playwright.config.ts` routes every spec file to **exactly one** project by filename suffix so `pnpm exec playwright test` never double-runs or artificially inflates test counts:

| Filename Suffix | Project | Browser / Viewport | Locale & Timezone | Purpose |
|---|---|---|---|---|
| `*.api.spec.ts` | `api` | Headless-free `APIRequestContext` | `ko-KR`, `Asia/Seoul` | Fast, deterministic REST API, RBAC, concurrency bursts, workflow transitions, binary exports |
| `*.desktop.spec.ts` | `desktop` | Chromium `1280×800` | `ko-KR`, `Asia/Seoul` | Desktop UI specs (Korea SVG Map, Venue Detail, Calendar↔Timeline, Tour Planner, Partner/Admin portals) & Desktop Tier 4 journeys |
| `*.mobile.spec.ts` | `mobile` | Chromium `390×844` (`isMobile: true`, `hasTouch: true`, `deviceScaleFactor: 2`) | `ko-KR`, `Asia/Seoul` | Mobile responsive Calendar↔Timeline (`AC-03`), mobile navigation, mobile Tour & end-to-end booking journeys |

### 3.3 Harmonized 100% Disjoint Date Partitions (`e2e/helpers/slotAllocator.ts`)

To guarantee mathematical zero-collision isolation across all 4 tiers without relying on mutable DB resets between specs:

| Tier | Partition Range | Capacity & Allocation Rule | Reserved Special Dates |
|---|---|---|---|
| **Current KST Month** | Dynamic `currentKstMonth()` | Read-only discovery + dynamic `allocateCurrentMonthOpenDay()` with distinct `preferredOffset` per map-decrement test (`T3-14`, `T3-19`, `T4-02`) | Restored in `finally` where partner-blocked |
| **Tier 1 (`T1`)** | `2027-02-01` .. `2027-09-30` | Non-holiday weekdays (`0..139`) & weekends (`0..57`) in `2027-02-01..2027-08-22` + 5 exclusive 7-day windows in `2027-08-23..2027-09-30` | Skips `2027-05-05` & `2027-05-06` (exclusively reserved for `T3-10`) and `2027-08-15` (exclusively reserved for `T1-F06-05` holiday check) |
| **Tier 2 (`T2`)** | `2027-10-01` .. `2028-06-30` | Non-holiday weekdays (`0..153`) & weekends (`0..63`) in `2027-10-01..2028-05-14` + 6 exclusive 7-day windows in `2028-05-15..2028-06-30` | Skips Korean statutory holidays (`2028-03-01`, `2028-05-05`, etc.) from general weekday allocation; reserved constants exported for `EC-07` |
| **Tier 3 (`T3`)** | `2028-07-01` .. `2029-03-31` | **39 exclusive 7-day week windows** (`index` `0..38`, easily covering 28 tests × 7 days = 196 days); both `allocateDate('T3', i)` and `allocateWeekWindow('T3', i)` stay strictly inside index `i`'s 7-day window | Explicit `T3_HOLIDAY_PAIR = { holiday: '2027-05-05', weekday: '2027-05-06' }` for `T3-10` |
| **Tier 4 (`T4`)** | `2029-04-01` .. `2029-11-30` | **34 exclusive 7-day week windows** (`index` `0..33`, easily covering 14 scenarios × 7 days = 98 days); both `allocateDate('T4', i)` and `allocateWeekWindow('T4', i)` stay strictly inside index `i`'s 7-day window | Zero-data partner analytics probe may use `2029-12-01..2029-12-07` on a fresh venue |

Out-of-bounds `index` values immediately throw a descriptive `RangeError` so partition overlap is structurally impossible.

### 3.4 Environment & Toolchain Notes (Critical Operational Warnings)

1. **Python `playwright` in `PATH` Warning:**
   - In this VM, `/opt/pyenv/shims/playwright` (Python Playwright `1.65.2`) precedes Node binaries in `PATH`. Running bare `playwright test` invokes Python Playwright and fails (`invalid choice: 'test'`).
   - **ALWAYS** invoke Playwright via `pnpm exec playwright test`, `npx playwright test`, `pnpm test:e2e`, or an explicit `node_modules/.bin/playwright` path.
2. **Browser Binary Alignment (`@playwright/test@1.65.1`):**
   - `PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright` is pre-populated with `chromium-1255`, `firefox-1572`, and `webkit-2388` matching `playwright-core@1.65.1`.
   - Pinning `@playwright/test@1.65.1` in root `devDependencies` (during M1/M5) guarantees **zero browser download overhead** when executing the full E2E suite.
3. **Deterministic Auto-Expiry Testing (`F-15` / `AC-09`):**
   - `POST /api/system/run-maintenance` accepts Admin authentication OR `X-Maintenance-Key` (configured via `MAINTENANCE_KEY` in `playwright.config.ts`). Supporting optional `{ asOf?: string }` (in test mode) or `paymentDeadlineBusinessDays: 0` enables 100% deterministic opaque-box verification of 3-Korean-business-day expiry without mutating SQLite rows directly.
4. **Server & DB Lifecycle:**
   - Default isolated run: `E2E_PORT` (default `3100`), `DB_PATH` & `UPLOAD_DIR` inside `os.tmpdir()/daedanwi-e2e-<runId>`, `workers: 1`.
   - External target run: set `E2E_BASE_URL=http://127.0.0.1:3000` (`reuseExistingServer: true`, skips tmp cleanup).

---

## 4. Tier 4 Real-World Application Scenarios (14 Journeys Covering `AC-01`..`AC-13`)

| # | Spec File & Project | Scenario Title | Roles & Features Exercised | AC Coverage |
|---|---|---|---|---|
| 1 | `01-nationwide-discovery-and-specs.desktop.spec.ts` (`desktop`) | Nationwide 5-Region Multi-Condition Search & `청주예술의전당 대공연장` Full Appendix 1 Spec + Equipment PDF + View Counter | Anonymous / `planner1`, `partner1` (`F-01`, `F-02`, `F-04`, `F-05`, `F-06`) | `AC-01` |
| 2 | `02-interactive-map-monthly-days.desktop.spec.ts` (`desktop`) | Interactive 5-Region Korea SVG Map Drilldown & Live `당월 대관 가능 일수` Decrement After Confirmation | `planner1`, `partner1` (`F-01`, `F-03`, `F-14`, `F-24`) | `AC-02` |
| 3 | `03-dual-viewport-calendar-timeline.desktop.spec.ts` (`desktop`) | Dual-Viewport Desktop (`1280×800`) & Mobile (`390×844`) Calendar ↔ Horizontal Timeline Toggle & 3-State Setup-to-Strike Walkthrough | `planner1`, `planner2`, `partner1` (`F-07`, `F-11`, `F-14`, `F-19`) | `AC-03` |
| 4 | `04-multi-region-tour-planner.desktop.spec.ts` (`desktop`) | 3-Region Tour Plan (`수도권`→`충청권`→`영남권`), Overlap Conflict Resolution & Live Competing Stale-Slot Alert | `planner1`, `planner2`, `partner2` (`F-01`, `F-08`, `F-09`, `F-14`) | `AC-04` |
| 5 | `05-full-booking-esign-payment-lifecycle.desktop.spec.ts` (`desktop`) | Complete Rental Lifecycle: Validation → 4 Docs → Partner Review & Approve → E-Sign (SHA-256 PDF) → `CARD` PG Payment → `CONFIRMED` | `planner1`, `partner1` (`F-09`, `F-10`, `F-12`, `F-13`, `F-14`, `F-16`) | `AC-05`, `AC-08` |
| 6 | `06-competing-planners-fifo-queue.desktop.spec.ts` (`desktop`) | Competing Planners `#1` & `#2` FIFO Queue Priority, Mandatory Reason Rejection & Queue-Aware Slot Release | `planner1`, `planner2`, `partner1` (`F-07`, `F-11`, `F-12`, `F-16`) | `AC-06` |
| 7 | `07-supplement-and-conditional-approval.desktop.spec.ts` (`desktop`) | Partner Supplement Request (`보완 대기`) → Planner Versioned Re-Upload (`v1`→`v2`) → Conditional Approval → Accept → E-Sign → `VIRTUAL_ACCOUNT` Confirmed | `planner1`, `partner1` (`F-10`, `F-12`, `F-13`, `F-14`, `F-16`) | `AC-07` |
| 8 | `08-business-day-auto-expiry.desktop.spec.ts` (`desktop`) | Korean Business-Day Deadline Verification (`+3` Business Days) & Idempotent Maintenance Auto-Expiry Sweep with Queue-Aware Release | `planner1`, `planner2`, `partner1`, `admin` (`F-11`, `F-12`, `F-15`, `F-16`) | `AC-09` |
| 9 | `09-partner-onboarding-venue-house-event.desktop.spec.ts` (`desktop`) | Fresh Partner Onboarding (`PENDING`) → Admin Approval → Appendix 1 Venue Creation → Admin Venue Approval → `자체 기획공연` Blocking → Public Search | Fresh Partner, `admin`, `planner1` (`F-01`, `F-07`, `F-18`, `F-19`, `F-21`) | `AC-10` |
| 10 | `10-planner-analytics-and-exports.desktop.spec.ts` (`desktop`) | Planner Analytics Regional Dashboard & Verified Pure-Node `.xlsx` (UTF-8 Korean) + Embedded-Font `.pdf` Downloads (Strict Tenant Isolation) | Fresh Planner A, Fresh Planner B, `partner1`, `partner2` (`F-17`, `F-23`) | `AC-11` |
| 11 | `11-partner-analytics-dashboard.desktop.spec.ts` (`desktop`) | Partner Analytics Dashboard: Live External vs House-Event Occupancy `%`, Anonymized Peer Views Benchmark & Base/Ancillary Revenue Split | `partner1`, `planner1` (`F-04`, `F-14`, `F-19`, `F-20`) | `AC-12` |
| 12 | `12-admin-governance-rbac-security.desktop.spec.ts` (`desktop`) | Full Admin Governance (Region Master `409` Guard, Partner Approvals, Last-Admin `400` Guard, CS Ticket Resolution) + Cross-Role RBAC/IDOR Security Matrix | Anonymous, `planner1`, `planner2`, `partner1`, `partner2`, `admin` (`F-21`, `F-22`, `F-23`) | `AC-13` |
| 13 | `13-mobile-planner-end-to-end.mobile.spec.ts` (`mobile`) | Mobile (`390×844`) End-to-End Planner Journey: Login → Explore → Horizontal Timeline → Apply → E-Sign → `BANK_TRANSFER` Confirmed (Zero Overflow) | `planner1`, `partner1` (`F-01`, `F-02`, `F-07`, `F-09`, `F-13`, `F-14`) | `AC-01`, `AC-03`, `AC-08` |
| 14 | `14-peak-open-season-burst-and-triage.desktop.spec.ts` (`desktop`) | Peak Open-Season 12-Planner Simultaneous Burst (`Promise.all`) → Partner UI FIFO Queue Triage → `#1` Confirm → `#2..#12` Auto-Reject | 12 Fresh Planners, `partner1`, `planner1` (`F-07`, `F-11`, `F-14`, `F-16`, `F-24`) | `AC-06`, `AC-08` |

---

## 5. Coverage Thresholds & Verification Commands

### 5.1 Quantitative Thresholds (`N = 24` Features)

| Tier | Directory | Minimum Threshold (`SCOPE.md`) | Planned Target | Scope |
|---|---|---:|---:|---|
| **Tier 1** | `e2e/tier1-features/` | `>= 120` (`>= 5` per feature) | **125** | Isolated happy-path tests across `F-01..F-24` |
| **Tier 2** | `e2e/tier2-boundaries/` | `>= 120` (`>= 5` per feature) | **128** | Boundary, corner, negative, security & `EC-01..EC-20` tests across `F-01..F-24` |
| **Tier 3** | `e2e/tier3-combinations/` | `>= 24` | **28** | Pairwise combinations, concurrency races, multi-round workflows & responsive UI pairs |
| **Tier 4** | `e2e/tier4-workloads/` | `>= 12` | **14** | Full Playwright browser + API real-world scenarios across all 3 portals (`AC-01..AC-13`) |
| **TOTAL** | `e2e/` | **`>= 276`** | **295** | Zero duplicates, zero skipped, zero empty, zero tautologies |

### 5.2 Pre-M5 Static Verification Commands (No Unfinished Server Required)

```bash
# 1. Strict TypeScript check on playwright.config.ts and e2e/**/*.ts
pnpm exec tsc -p e2e/tsconfig.json --noEmit

# 2. Playwright test discovery & exact per-tier counts (never bare `playwright`!)
pnpm exec playwright test --list
for tier in tier1-features tier2-boundaries tier3-combinations tier4-workloads; do
  count=$(pnpm exec playwright test "e2e/${tier}" --list | grep -E '^\s+\[(api|desktop|mobile)\]' | wc -l)
  echo "${tier}: ${count}"
done

# 3. Hygiene checks: zero skipped/fixme/only, zero internal shared/server/client imports
grep -rnE 'test\.(skip|fixme|only)\s*\(' e2e/ || echo "OK: no skip/fixme/only"
grep -rnE "from\s+['\"](\.\./)+(shared|server|client)" e2e/ || echo "OK: zero internal imports"
```

### 5.3 M5 Execution Commands (Against Built App)

```bash
# Build production server + client bundle first
pnpm build

# Sequential tier-by-tier pass (recommended in M5 Phase 1)
pnpm exec playwright test e2e/tier1-features
pnpm exec playwright test e2e/tier2-boundaries
pnpm exec playwright test e2e/tier3-combinations
pnpm exec playwright test e2e/tier4-workloads

# Full suite (all 4 tiers, isolated tmpdir SQLite DB on E2E_PORT=3100)
pnpm exec playwright test

# Target an already-running server instance
E2E_BASE_URL=http://127.0.0.1:3000 pnpm exec playwright test
```
