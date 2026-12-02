# 대단위전국매칭 (Nationwide Performing Arts Venue Search & Rental Management Platform)

전국 5대 대단위 권역(수도권·충청권·호남권·영남권·강원/제주권) 공연장 검색, 실시간 가용 일정(캘린더/타임라인), 투어 플래너, 대관 신청·10단계 심사 워크플로우·전자계약서 서명·PG 결제 및 파트너/관리자 포털을 제공하는 풀스택 TypeScript 웹 애플리케이션입니다.

## 아키텍처 & 기술 스택

- **Monorepo (`pnpm` workspace):**
  - `shared/`: 도메인 타입, Zod 검증 스키마(별첨 1 표준 공연장 스펙 포함), 10단계 대관 상태 머신, 한국 공휴일·영업일 계산기, 슬롯/요금 계산 엔진
  - `server/`: Node.js 22 + Express 5 + TypeScript + SQLite (`better-sqlite3` WAL 모드, `BEGIN IMMEDIATE` 트랜잭션 락) + `multer` + `jsonwebtoken` + `crypto.scrypt` + AES-256-GCM 필드 암호화 + `exceljs` (`.xlsx`) + `pdfkit` (한글 NotoSansCJK 폰트 임베딩 `.pdf`)
  - `client/`: React 19 + Vite 6 + Tailwind CSS 4 + React Router + Recharts + Lucide Icons (데스크톱 `1280×800` & 모바일 `390×844` 반응형 지원)
  - `e2e/`: Playwright + REST API E2E 테스트 스위트 (Tier 1~4, 295개 시나리오)

## 주요 기능

1. **전국 5대 권역 탐색 & 인터랙티브 지도**: 5대 권역 SVG 지도, 당월 대관 가능 일수 핀 배지, 시/군/구·좌석 규모·유형·희망 일정 다중 필터 검색
2. **공연장 상세(별첨 1) & 실시간 가용 일정**: 객석·무대 규격·장비 현황 PDF·단가표·제한사항 조회, 캘린더 ↔ 가로 스크롤 타임라인 전환 (가능/대기/점유 3상태 + 전일 복합 슬롯 계산)
3. **전국 투어 플래너**: 다수 권역 공연장 임시 일정 장바구니, 날짜 충돌 경고, 실시간 점유/차단 변경 감지, 예상 대관료 합산
4. **대관 신청 & 10단계 워크플로우**: 필수 서류 4종 첨부 및 보완 서류 버전 관리, 원자적 FIFO 접수 순번, 조건부 승인/보완/반려/취소, 큐-인식 슬롯 해제, 한국 영업일 기준 기한 만료 자동 취소
5. **전자계약서 서명 & PG 결제**: SHA-256 해시 기록 한글 PDF 계약서 자동 생성, 카드/가상계좌/계좌이체 멱등성 결제, `confirmed_slot_locks` 유니크 락으로 중복 확정 원천 차단 및 경합 신청 자동 반려
6. **파트너 · 기획자 · 관리자 포털**: 별첨 1 공연장 등록/수정, 자체 기획공연 일정 차단, 가동률·동일 권역 익명 평균 조회수·정산 대시보드, UTF-8 `.xlsx` & 한글 `.pdf` 내보내기, 권역 마스터·입점 승인·RBAC·CS 관리

## 빠른 시작

```bash
# 의존성 설치
pnpm install

# 전체 빌드 (shared -> server -> client)
pnpm build

# 로컬 DB 시드 (최초 서버 실행 시 빈 DB는 자동 시드됨)
pnpm db:seed

# 프로덕션 서버 실행 (기본 포트 3000)
pnpm start
```

### 개발 모드

```bash
pnpm dev
```

### 테스트 & 검증

```bash
pnpm typecheck   # 전체 워크스페이스 strict TypeScript 검사
pnpm lint        # ESLint 검사
pnpm test        # Vitest 단위/통합 테스트
pnpm test:e2e    # Playwright 전체 E2E 테스트 (API + Desktop + Mobile)
```

## 데모 계정 (공통 비밀번호: `Demo1234!`)

| 역할 | 이메일 | 비고 |
|---|---|---|
| 공연 기획자 1 | `planner1@demo.kr` | 서울문화기획 |
| 공연 기획자 2 | `planner2@demo.kr` | 전국투어프로덕션 |
| 공연장 운영자 1 | `partner1@demo.kr` | 승인 완료 (청주예술의전당 등 충청/수도권) |
| 공연장 운영자 2 | `partner2@demo.kr` | 승인 완료 (호남/영남/강원·제주권) |
| 공연장 운영자 3 | `partner_pending@demo.kr` | 관리자 입점 승인 대기 |
| 시스템 관리자 | `admin@demo.kr` | 전체 마스터 데이터·승인·RBAC·CS 권한 |
