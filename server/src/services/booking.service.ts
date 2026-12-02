import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ACTIVE_BOOKING_STATUSES,
  EXPIRABLE_BOOKING_STATUSES,
  MANDATORY_DOCUMENT_TYPES,
  addCalendarDays,
  addKoreanBusinessDays,
  calculateBookingPrice,
  evaluateTransition,
  expandTimeSlot,
  getTodayKst,
  toKstDateString,
  type AtomicTimeSlot,
  type BookingAction,
  type BookingStatus,
  type CreateBookingInput,
  type MandatoryDocumentType,
  type TimeSlot,
  type VenueBaseRateDTO,
} from '@venue/shared';
import type { AppConfig } from '../config/env.js';
import { runInImmediateTransaction, type DbInstance } from '../db/connection.js';
import type { AuthenticatedUser } from '../middleware/auth.js';
import {
  AppError,
  badRequest,
  conflict,
  forbidden,
  notFound,
  unprocessable,
} from '../middleware/errorHandler.js';
import { assertBookingAccess } from '../middleware/rbac.js';
import { persistUploadedFile, type StoredUploadedFile } from '../middleware/upload.js';
import { FieldCipher } from '../security/crypto.js';
import { NotificationService } from './notification.service.js';
import { ScheduleService } from './schedule.service.js';

export const AUTO_REJECT_COMPETING_REASON = '선순위 대관 최종 확정으로 인한 자동 반려';

interface BookingRow {
  id: number;
  application_no: string;
  venue_id: number;
  planner_id: number;
  tour_plan_id: number | null;
  performance_title: string;
  performance_genre: string;
  host_org: string;
  organizer_org: string;
  organizer_contact_enc: string;
  expected_audience_count: number;
  notes: string;
  status: BookingStatus;
  review_comment: string | null;
  rejection_reason: string | null;
  supplement_request_reason: string | null;
  conditional_terms: string | null;
  conditions_accepted_at: string | null;
  base_fee_krw: number;
  ancillary_fee_krw: number;
  subtotal_krw: number;
  vat_krw: number;
  total_fee_krw: number;
  deposit_fee_krw: number;
  submitted_at: string;
  approved_at: string | null;
  payment_due_at: string | null;
  confirmed_at: string | null;
  cancelled_at: string | null;
  deadline_reminded_at: string | null;
  d_day_reminded_at: string | null;
  created_at: string;
  updated_at: string;
  venue_name_ko: string;
  venue_partner_id: number;
  venue_road_address: string;
  venue_payment_deadline_business_days: number;
  region_code: string;
  region_name_ko: string;
  planner_name: string;
  planner_email: string;
  planner_org: string;
}

interface SlotRequestRow {
  id: number;
  booking_id: number;
  venue_id: number;
  slot_date: string;
  time_slot: AtomicTimeSlot;
  requested_slot_type: TimeSlot;
  queue_number: number;
}

export class BookingService {
  private readonly activeStatusPlaceholders = ACTIVE_BOOKING_STATUSES.map(() => '?').join(', ');
  private readonly expirableStatusPlaceholders = EXPIRABLE_BOOKING_STATUSES.map(() => '?').join(', ');

  constructor(
    private readonly db: DbInstance,
    private readonly config: AppConfig,
    private readonly cipher: FieldCipher,
    private readonly scheduleService: ScheduleService,
    private readonly notificationService: NotificationService,
  ) {}

  getHolidaysSet(): Set<string> {
    const rows = this.db
      .prepare('SELECT holiday_date FROM kr_holidays')
      .all() as Array<{ holiday_date: string }>;
    return new Set(rows.map((r) => r.holiday_date));
  }

  private loadBookingRow(bookingId: number): BookingRow {
    const row = this.db
      .prepare(
        `SELECT b.*,
                v.name_ko AS venue_name_ko,
                v.partner_id AS venue_partner_id,
                v.road_address AS venue_road_address,
                v.payment_deadline_business_days AS venue_payment_deadline_business_days,
                rz.code AS region_code,
                rz.name_ko AS region_name_ko,
                u.name AS planner_name,
                u.email AS planner_email,
                u.organization AS planner_org
         FROM booking_applications b
         JOIN venues v ON v.id = b.venue_id
         JOIN region_zones rz ON rz.id = v.region_zone_id
         JOIN users u ON u.id = b.planner_id
         WHERE b.id = ?`,
      )
      .get(bookingId) as BookingRow | undefined;

    if (!row) {
      throw notFound('대관 신청을 찾을 수 없습니다.', 'BOOKING_NOT_FOUND');
    }
    return row;
  }

  formatBookingDetail(bookingId: number): Record<string, unknown> {
    const row = this.loadBookingRow(bookingId);

    const slots = this.db
      .prepare(
        `SELECT id, venue_id, slot_date, time_slot, requested_slot_type, queue_number
         FROM booking_slot_requests
         WHERE booking_id = ?
         ORDER BY slot_date ASC, time_slot ASC`,
      )
      .all(bookingId) as SlotRequestRow[];

    const segments = this.db
      .prepare(
        `SELECT id, phase, start_datetime, end_datetime, notes
         FROM booking_schedule_segments
         WHERE booking_id = ?
         ORDER BY start_datetime ASC`,
      )
      .all(bookingId) as Array<{
      id: number;
      phase: string;
      start_datetime: string;
      end_datetime: string;
      notes: string;
    }>;

    const ancillaryItems = this.db
      .prepare(
        `SELECT id, ancillary_fee_id, item_name, unit_type, unit_price_krw, quantity, line_total_krw
         FROM booking_ancillary_items
         WHERE booking_id = ?
         ORDER BY id ASC`,
      )
      .all(bookingId) as Array<{
      id: number;
      ancillary_fee_id: number | null;
      item_name: string;
      unit_type: string;
      unit_price_krw: number;
      quantity: number;
      line_total_krw: number;
    }>;

    const documents = this.db
      .prepare(
        `SELECT id, doc_type, version, original_filename, mime_type, file_size_bytes,
                checksum_sha256, supplement_note, uploaded_by, uploaded_at
         FROM booking_documents
         WHERE booking_id = ?
         ORDER BY doc_type ASC, version ASC`,
      )
      .all(bookingId) as Array<{
      id: number;
      doc_type: string;
      version: number;
      original_filename: string;
      mime_type: string;
      file_size_bytes: number;
      checksum_sha256: string;
      supplement_note: string | null;
      uploaded_by: number;
      uploaded_at: string;
    }>;

    const history = this.db
      .prepare(
        `SELECT id, from_status, to_status, actor_id, actor_role, action, reason, created_at
         FROM booking_status_history
         WHERE booking_id = ?
         ORDER BY id ASC`,
      )
      .all(bookingId) as Array<{
      id: number;
      from_status: string | null;
      to_status: string;
      actor_id: number | null;
      actor_role: string;
      action: string;
      reason: string | null;
      created_at: string;
    }>;

    const contractRow = this.db
      .prepare(
        `SELECT id, provider, external_document_id, status, signer_name, contract_hash_sha256,
                signed_pdf_path, signed_at, expires_at, created_at
         FROM contracts
         WHERE booking_id = ?`,
      )
      .get(bookingId) as
      | {
          id: number;
          provider: string;
          external_document_id: string;
          status: string;
          signer_name: string;
          contract_hash_sha256: string | null;
          signed_pdf_path: string | null;
          signed_at: string | null;
          expires_at: string | null;
          created_at: string;
        }
      | undefined;

    const payments = this.db
      .prepare(
        `SELECT id, payment_type, method, pg_provider, pg_transaction_id, idempotency_key,
                amount_krw, base_fee_krw, ancillary_fee_krw, vat_krw, status, settlement_status,
                receipt_no, paid_at, settled_at, refunded_at, refund_reason, created_at
         FROM payments
         WHERE booking_id = ?
         ORDER BY id DESC`,
      )
      .all(bookingId) as Array<{
      id: number;
      payment_type: string;
      method: string;
      pg_provider: string;
      pg_transaction_id: string;
      idempotency_key: string | null;
      amount_krw: number;
      base_fee_krw: number;
      ancillary_fee_krw: number;
      vat_krw: number;
      status: string;
      settlement_status: string;
      receipt_no: string | null;
      paid_at: string | null;
      settled_at: string | null;
      refunded_at: string | null;
      refund_reason: string | null;
      created_at: string;
    }>;

    const minQueueNumber =
      slots.length > 0 ? Math.min(...slots.map((s) => s.queue_number)) : 1;

    return {
      id: row.id,
      applicationNo: row.application_no,
      venueId: row.venue_id,
      venueNameKo: row.venue_name_ko,
      venuePartnerId: row.venue_partner_id,
      venueRoadAddress: row.venue_road_address,
      regionCode: row.region_code,
      regionNameKo: row.region_name_ko,
      plannerId: row.planner_id,
      plannerName: row.planner_name,
      plannerEmail: row.planner_email,
      plannerOrg: row.planner_org,
      tourPlanId: row.tour_plan_id,
      performanceTitle: row.performance_title,
      performanceGenre: row.performance_genre,
      hostOrg: row.host_org,
      organizerOrg: row.organizer_org,
      organizerContact: this.cipher.decrypt(row.organizer_contact_enc),
      expectedAudienceCount: row.expected_audience_count,
      notes: row.notes,
      status: row.status,
      queueNumber: minQueueNumber,
      reviewComment: row.review_comment,
      rejectionReason: row.rejection_reason,
      supplementRequestReason: row.supplement_request_reason,
      conditionalTerms: row.conditional_terms,
      conditionsAcceptedAt: row.conditions_accepted_at,
      baseFeeKrw: row.base_fee_krw,
      ancillaryFeeKrw: row.ancillary_fee_krw,
      subtotalKrw: row.subtotal_krw,
      vatKrw: row.vat_krw,
      totalFeeKrw: row.total_fee_krw,
      depositFeeKrw: row.deposit_fee_krw,
      submittedAt: row.submitted_at,
      approvedAt: row.approved_at,
      paymentDueAt: row.payment_due_at,
      confirmedAt: row.confirmed_at,
      cancelledAt: row.cancelled_at,
      slots: slots.map((s) => ({
        id: s.id,
        venueId: s.venue_id,
        slotDate: s.slot_date,
        timeSlot: s.time_slot,
        requestedSlotType: s.requested_slot_type,
        queueNumber: s.queue_number,
      })),
      scheduleSegments: segments.map((s) => ({
        id: s.id,
        phase: s.phase,
        startDatetime: s.start_datetime,
        endDatetime: s.end_datetime,
        notes: s.notes,
      })),
      ancillaryItems: ancillaryItems.map((a) => ({
        id: a.id,
        feeId: a.ancillary_fee_id,
        itemName: a.item_name,
        unitType: a.unit_type,
        unitPriceKrw: a.unit_price_krw,
        quantity: a.quantity,
        lineTotalKrw: a.line_total_krw,
      })),
      documents: documents.map((d) => ({
        id: d.id,
        docType: d.doc_type,
        version: d.version,
        originalFilename: d.original_filename,
        mimeType: d.mime_type,
        fileSizeBytes: d.file_size_bytes,
        checksumSha256: d.checksum_sha256,
        supplementNote: d.supplement_note,
        uploadedBy: d.uploaded_by,
        uploadedAt: d.uploaded_at,
        downloadUrl: `/api/bookings/${row.id}/documents/${d.id}`,
      })),
      history: history.map((h) => ({
        id: h.id,
        fromStatus: h.from_status,
        toStatus: h.to_status,
        actorId: h.actor_id,
        actorRole: h.actor_role,
        action: h.action,
        reason: h.reason,
        createdAt: h.created_at,
      })),
      statusHistory: history.map((h) => ({
        id: h.id,
        fromStatus: h.from_status,
        toStatus: h.to_status,
        actorId: h.actor_id,
        actorRole: h.actor_role,
        action: h.action,
        reason: h.reason,
        createdAt: h.created_at,
      })),
      contract: contractRow
        ? {
            id: contractRow.id,
            provider: contractRow.provider,
            externalDocumentId: contractRow.external_document_id,
            status: contractRow.status,
            signerName: contractRow.signer_name,
            sha256: contractRow.contract_hash_sha256,
            documentHash: contractRow.contract_hash_sha256,
            contractHashSha256: contractRow.contract_hash_sha256,
            signedAt: contractRow.signed_at,
            expiresAt: contractRow.expires_at,
            pdfUrl: contractRow.signed_pdf_path ? `/api/bookings/${row.id}/contract/pdf` : null,
          }
        : null,
      payments: payments.map((p) => ({
        id: p.id,
        paymentType: p.payment_type,
        method: p.method,
        pgProvider: p.pg_provider,
        pgTransactionId: p.pg_transaction_id,
        idempotencyKey: p.idempotency_key,
        amountKrw: p.amount_krw,
        baseFeeKrw: p.base_fee_krw,
        ancillaryFeeKrw: p.ancillary_fee_krw,
        vatKrw: p.vat_krw,
        status: p.status,
        settlementStatus: p.settlement_status,
        receiptNo: p.receipt_no,
        paidAt: p.paid_at,
        settledAt: p.settled_at,
        refundedAt: p.refunded_at,
        refundReason: p.refund_reason,
        createdAt: p.created_at,
      })),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /**
   * Queue-Aware Release (A-06):
   * Reverts venue_schedule_slots to AVAILABLE ONLY if 0 active bookings remain for (venue_id, slot_date, time_slot).
   * Must be called inside a transaction.
   */
  releaseSlotsIfNoActiveQueue(
    slots: ReadonlyArray<{ venueId: number; slotDate: string; timeSlot: AtomicTimeSlot }>,
  ): void {
    const countStmt = this.db.prepare(
      `SELECT COUNT(*) AS cnt
       FROM booking_slot_requests r
       JOIN booking_applications b ON b.id = r.booking_id
       WHERE r.venue_id = ? AND r.slot_date = ? AND r.time_slot = ?
         AND b.status IN (${this.activeStatusPlaceholders})`,
    );

    const updateStmt = this.db.prepare(
      `UPDATE venue_schedule_slots
       SET status = ?, version = version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE venue_id = ? AND slot_date = ? AND time_slot = ?
         AND block_source = 'NONE' AND confirmed_booking_id IS NULL`,
    );

    for (const s of slots) {
      const remaining = (
        countStmt.get(s.venueId, s.slotDate, s.timeSlot, ...ACTIVE_BOOKING_STATUSES) as { cnt: number }
      ).cnt;
      const nextSlotStatus = remaining > 0 ? 'PENDING' : 'AVAILABLE';
      updateStmt.run(nextSlotStatus, s.venueId, s.slotDate, s.timeSlot);
    }
  }

  createBooking(
    user: AuthenticatedUser,
    input: CreateBookingInput,
    uploadedFiles: Express.Multer.File[],
  ): {
    booking: Record<string, unknown>;
    queueNumbers: Array<{ slotDate: string; timeSlot: AtomicTimeSlot; queueNumber: number }>;
  } {
    // 1. Fetch venue & check occupied/blocked slots FIRST so booking a HOUSE_EVENT/CONFIRMED slot returns 409 immediately
    const venue = this.db
      .prepare(
        `SELECT id, partner_id, name_ko, total_seats, allow_late_night_work,
                approval_status, deposit_rate_pct, payment_deadline_business_days
         FROM venues WHERE id = ?`,
      )
      .get(input.venueId) as
      | {
          id: number;
          partner_id: number;
          name_ko: string;
          total_seats: number;
          allow_late_night_work: number;
          approval_status: string;
          deposit_rate_pct: number;
          payment_deadline_business_days: number;
        }
      | undefined;

    if (!venue || venue.approval_status !== 'APPROVED') {
      throw notFound('대관 신청 가능한 공연장을 찾을 수 없습니다.', 'VENUE_NOT_FOUND');
    }

    const preCheckSlotStmt = this.db.prepare(
      `SELECT status, block_source, confirmed_booking_id
       FROM venue_schedule_slots
       WHERE venue_id = ? AND slot_date = ? AND time_slot = ?`,
    );
    const preCheckLockStmt = this.db.prepare(
      `SELECT booking_id FROM confirmed_slot_locks
       WHERE venue_id = ? AND slot_date = ? AND time_slot = ?`,
    );
    for (const s of input.slots) {
      for (const atomic of expandTimeSlot(s.timeSlot)) {
        const existingLock = preCheckLockStmt.get(venue.id, s.slotDate, atomic);
        const existingSlot = preCheckSlotStmt.get(venue.id, s.slotDate, atomic) as
          | { status: string; block_source: string; confirmed_booking_id: number | null }
          | undefined;
        if (
          existingLock ||
          (existingSlot &&
            (existingSlot.status === 'OCCUPIED' ||
              existingSlot.block_source !== 'NONE' ||
              existingSlot.confirmed_booking_id !== null))
        ) {
          throw conflict(
            `이미 확정되거나 차단된 일정(${s.slotDate} ${atomic})에는 대관 신청할 수 없습니다.`,
            'SLOT_OCCUPIED',
            { slotDate: s.slotDate, timeSlot: atomic },
          );
        }
      }
    }

    // 2. Validate mandatory 4 documents (F-10)
    const filesByDocType = new Map<MandatoryDocumentType, Express.Multer.File>();
    for (const file of uploadedFiles) {
      const key = file.fieldname.trim() as MandatoryDocumentType;
      if ((MANDATORY_DOCUMENT_TYPES as readonly string[]).includes(key)) {
        filesByDocType.set(key, file);
      }
    }

    const missingDocTypes = MANDATORY_DOCUMENT_TYPES.filter((dt) => !filesByDocType.has(dt));
    if (missingDocTypes.length > 0) {
      throw unprocessable(
        `필수 제출 서류(${missingDocTypes.join(', ')})가 누락되었습니다.`,
        'MISSING_MANDATORY_DOCUMENTS',
        { missingDocTypes },
      );
    }

    if (input.expectedAudienceCount > venue.total_seats) {
      throw unprocessable(
        `예상 관객 수(${input.expectedAudienceCount}명)가 공연장 총 객석 수(${venue.total_seats}석)를 초과합니다.`,
        'CAPACITY_EXCEEDED',
        { expectedAudienceCount: input.expectedAudienceCount, totalSeats: venue.total_seats },
      );
    }

    const todayKst = getTodayKst();
    for (const s of input.slots) {
      if (s.slotDate < todayKst) {
        throw unprocessable(
          `과거 날짜(${s.slotDate})에는 대관 신청할 수 없습니다.`,
          'PAST_DATE_NOT_ALLOWED',
        );
      }
      if (s.timeSlot === 'LATE_NIGHT_SETUP' && venue.allow_late_night_work !== 1) {
        throw unprocessable(
          '해당 공연장은 심야 셋업(22:00~02:00) 작업을 허용하지 않습니다.',
          'LATE_NIGHT_NOT_ALLOWED',
        );
      }
    }

    // Validate tourPlanId if provided
    if (input.tourPlanId !== undefined && input.tourPlanId !== null) {
      const plan = this.db
        .prepare('SELECT id, planner_id FROM tour_plans WHERE id = ?')
        .get(input.tourPlanId) as { id: number; planner_id: number } | undefined;
      if (!plan || (user.role !== 'ADMIN' && plan.planner_id !== user.id)) {
        throw forbidden('본인의 투어 플랜에만 연결할 수 있습니다.', 'FORBIDDEN');
      }
    }

    // 3. Validate and persist uploaded files safely to protected UPLOAD_DIR
    const persistedDocs = new Map<MandatoryDocumentType, StoredUploadedFile>();
    const savedPaths: string[] = [];
    try {
      for (const docType of MANDATORY_DOCUMENT_TYPES) {
        const file = filesByDocType.get(docType)!;
        const stored = persistUploadedFile(file, this.config.UPLOAD_DIR, 'bookings');
        persistedDocs.set(docType, stored);
        savedPaths.push(stored.absolutePath);
      }
    } catch (err) {
      for (const p of savedPaths) {
        try {
          fs.unlinkSync(p);
        } catch {
          // ignore
        }
      }
      throw err;
    }

    // 4. Calculate itemized financials (A-09)
    const rateRows = this.db
      .prepare('SELECT day_type, time_slot, price_krw FROM venue_base_rates WHERE venue_id = ?')
      .all(venue.id) as Array<{
      day_type: VenueBaseRateDTO['dayType'];
      time_slot: VenueBaseRateDTO['timeSlot'];
      price_krw: number;
    }>;
    const baseRates: VenueBaseRateDTO[] = rateRows.map((r) => ({
      dayType: r.day_type,
      timeSlot: r.time_slot,
      priceKrw: r.price_krw,
    }));

    const resolvedAncillary: Array<{
      feeId: number;
      itemName: string;
      unitType: string;
      unitPriceKrw: number;
      quantity: number;
      lineTotalKrw: number;
    }> = [];

    for (const item of input.ancillaryItems ?? []) {
      const feeRow = this.db
        .prepare(
          `SELECT id, item_name, unit_type, unit_price_krw
           FROM venue_ancillary_fees
           WHERE id = ? AND venue_id = ? AND is_active = 1`,
        )
        .get(item.feeId, venue.id) as
        | { id: number; item_name: string; unit_type: string; unit_price_krw: number }
        | undefined;
      if (!feeRow) {
        for (const p of savedPaths) {
          try {
            fs.unlinkSync(p);
          } catch {
            // ignore
          }
        }
        throw badRequest(
          `유효하지 않은 부대설비 항목(feeId=${item.feeId})입니다.`,
          'INVALID_ANCILLARY_FEE',
        );
      }
      resolvedAncillary.push({
        feeId: feeRow.id,
        itemName: feeRow.item_name,
        unitType: feeRow.unit_type,
        unitPriceKrw: feeRow.unit_price_krw,
        quantity: item.quantity,
        lineTotalKrw: Math.round(feeRow.unit_price_krw * item.quantity),
      });
    }

    const holidays = this.getHolidaysSet();
    const pricing = calculateBookingPrice({
      baseRates,
      slots: input.slots,
      ancillaryItems: resolvedAncillary,
      holidays,
      vatRate: 0.1,
      depositRate: venue.deposit_rate_pct / 100,
    });

    // Expand requested slots to atomic slots
    const atomicRequests: Array<{
      slotDate: string;
      timeSlot: AtomicTimeSlot;
      requestedSlotType: TimeSlot;
    }> = [];
    for (const s of input.slots) {
      for (const atomic of expandTimeSlot(s.timeSlot)) {
        atomicRequests.push({
          slotDate: s.slotDate,
          timeSlot: atomic,
          requestedSlotType: s.timeSlot,
        });
      }
    }

    // 5. Atomic FIFO queue assignment & booking insertion inside BEGIN IMMEDIATE
    let createdBookingId = 0;
    const queueNumbers: Array<{ slotDate: string; timeSlot: AtomicTimeSlot; queueNumber: number }> = [];

    try {
      runInImmediateTransaction(this.db, () => {
        const checkSlotStmt = this.db.prepare(
          `SELECT status, block_source, confirmed_booking_id
           FROM venue_schedule_slots
           WHERE venue_id = ? AND slot_date = ? AND time_slot = ?`,
        );
        const checkLockStmt = this.db.prepare(
          `SELECT booking_id FROM confirmed_slot_locks
           WHERE venue_id = ? AND slot_date = ? AND time_slot = ?`,
        );
        const checkDupSelfStmt = this.db.prepare(
          `SELECT b.id
           FROM booking_slot_requests r
           JOIN booking_applications b ON b.id = r.booking_id
           WHERE r.venue_id = ? AND r.slot_date = ? AND r.time_slot = ?
             AND b.planner_id = ?
             AND b.status IN (${this.activeStatusPlaceholders})
           LIMIT 1`,
        );

        for (const reqSlot of atomicRequests) {
          const existingLock = checkLockStmt.get(venue.id, reqSlot.slotDate, reqSlot.timeSlot);
          const existingSlot = checkSlotStmt.get(venue.id, reqSlot.slotDate, reqSlot.timeSlot) as
            | { status: string; block_source: string; confirmed_booking_id: number | null }
            | undefined;

          if (
            existingLock ||
            (existingSlot &&
              (existingSlot.status === 'OCCUPIED' ||
                existingSlot.block_source !== 'NONE' ||
                existingSlot.confirmed_booking_id !== null))
          ) {
            throw conflict(
              `이미 확정되거나 차단된 일정(${reqSlot.slotDate} ${reqSlot.timeSlot})에는 대관 신청할 수 없습니다.`,
              'SLOT_OCCUPIED',
              { slotDate: reqSlot.slotDate, timeSlot: reqSlot.timeSlot },
            );
          }

          const dupSelf = checkDupSelfStmt.get(
            venue.id,
            reqSlot.slotDate,
            reqSlot.timeSlot,
            user.id,
            ...ACTIVE_BOOKING_STATUSES,
          );
          if (dupSelf) {
            throw conflict(
              `동일 일정(${reqSlot.slotDate} ${reqSlot.timeSlot})에 이미 진행 중인 본인의 대관 신청이 존재합니다.`,
              'DUPLICATE_ACTIVE_BOOKING',
              { slotDate: reqSlot.slotDate, timeSlot: reqSlot.timeSlot },
            );
          }
        }

        const applicationNo = `APP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        const contactEnc = this.cipher.encrypt(input.organizerContact);

        const insertBooking = this.db
          .prepare(
            `INSERT INTO booking_applications (
              application_no, venue_id, planner_id, tour_plan_id,
              performance_title, performance_genre, host_org, organizer_org, organizer_contact_enc,
              expected_audience_count, notes, status,
              base_fee_krw, ancillary_fee_krw, subtotal_krw, vat_krw, total_fee_krw, deposit_fee_krw
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SUBMITTED', ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            applicationNo,
            venue.id,
            user.id,
            input.tourPlanId ?? null,
            input.performanceTitle,
            input.performanceGenre,
            input.hostOrg,
            input.organizerOrg,
            contactEnc,
            input.expectedAudienceCount,
            input.notes ?? '',
            pricing.baseFeeKrw,
            pricing.ancillaryFeeKrw,
            pricing.subtotalKrw,
            pricing.vatKrw,
            pricing.totalFeeKrw,
            pricing.depositFeeKrw,
          );

        createdBookingId = Number(insertBooking.lastInsertRowid);

        const maxQueueStmt = this.db.prepare(
          `SELECT COALESCE(MAX(queue_number), 0) AS max_q
           FROM booking_slot_requests
           WHERE venue_id = ? AND slot_date = ? AND time_slot = ?`,
        );
        const insertSlotReqStmt = this.db.prepare(
          `INSERT INTO booking_slot_requests (
            booking_id, venue_id, slot_date, time_slot, requested_slot_type, queue_number
          ) VALUES (?, ?, ?, ?, ?, ?)`,
        );
        const upsertScheduleStmt = this.db.prepare(
          `INSERT INTO venue_schedule_slots (venue_id, slot_date, time_slot, status, block_source)
           VALUES (?, ?, ?, 'PENDING', 'NONE')
           ON CONFLICT(venue_id, slot_date, time_slot) DO UPDATE SET
             status = CASE WHEN venue_schedule_slots.status = 'OCCUPIED' THEN 'OCCUPIED' ELSE 'PENDING' END,
             version = venue_schedule_slots.version + 1,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
        );

        for (const reqSlot of atomicRequests) {
          const maxQ = (
            maxQueueStmt.get(venue.id, reqSlot.slotDate, reqSlot.timeSlot) as { max_q: number }
          ).max_q;
          const nextQ = maxQ + 1;
          insertSlotReqStmt.run(
            createdBookingId,
            venue.id,
            reqSlot.slotDate,
            reqSlot.timeSlot,
            reqSlot.requestedSlotType,
            nextQ,
          );
          upsertScheduleStmt.run(venue.id, reqSlot.slotDate, reqSlot.timeSlot);
          queueNumbers.push({
            slotDate: reqSlot.slotDate,
            timeSlot: reqSlot.timeSlot,
            queueNumber: nextQ,
          });
        }

        const insertSegStmt = this.db.prepare(
          `INSERT INTO booking_schedule_segments (booking_id, phase, start_datetime, end_datetime, notes)
           VALUES (?, ?, ?, ?, ?)`,
        );
        for (const seg of input.scheduleSegments) {
          insertSegStmt.run(
            createdBookingId,
            seg.phase,
            seg.startDatetime,
            seg.endDatetime,
            seg.notes ?? '',
          );
        }

        const insertAncStmt = this.db.prepare(
          `INSERT INTO booking_ancillary_items (
            booking_id, ancillary_fee_id, item_name, unit_type, unit_price_krw, quantity, line_total_krw
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const anc of resolvedAncillary) {
          insertAncStmt.run(
            createdBookingId,
            anc.feeId,
            anc.itemName,
            anc.unitType,
            anc.unitPriceKrw,
            anc.quantity,
            anc.lineTotalKrw,
          );
        }

        const insertDocStmt = this.db.prepare(
          `INSERT INTO booking_documents (
            booking_id, doc_type, version, original_filename, stored_filename,
            mime_type, file_size_bytes, checksum_sha256, uploaded_by
          ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)`,
        );
        for (const docType of MANDATORY_DOCUMENT_TYPES) {
          const stored = persistedDocs.get(docType)!;
          insertDocStmt.run(
            createdBookingId,
            docType,
            stored.originalFilename,
            stored.relativePath,
            stored.mimeType,
            stored.fileSizeBytes,
            stored.checksumSha256,
            user.id,
          );
        }

        this.db
          .prepare(
            `INSERT INTO booking_status_history (
              booking_id, from_status, to_status, actor_id, actor_role, action, reason
            ) VALUES (?, NULL, 'SUBMITTED', ?, ?, 'SUBMIT', '대관 신청서 및 필수 서류 4종 제출')`,
          )
          .run(createdBookingId, user.id, user.role);

        if (input.tourPlanId) {
          const linkStopStmt = this.db.prepare(
            `UPDATE tour_plan_stops
             SET linked_booking_id = ?
             WHERE tour_plan_id = ? AND venue_id = ? AND slot_date = ? AND time_slot = ?`,
          );
          for (const s of input.slots) {
            linkStopStmt.run(createdBookingId, input.tourPlanId, venue.id, s.slotDate, s.timeSlot);
          }
        }
      });
    } catch (err) {
      for (const p of savedPaths) {
        try {
          fs.unlinkSync(p);
        } catch {
          // ignore
        }
      }
      throw err;
    }

    this.scheduleService.invalidateVenueScheduleCache(venue.id);

    const firstQueue = queueNumbers[0]?.queueNumber ?? 1;
    this.notificationService.notify({
      userId: user.id,
      bookingId: createdBookingId,
      eventType: 'BOOKING_SUBMITTED',
      title: `[대관 신청 완료] ${venue.name_ko}`,
      body: `'${input.performanceTitle}' 대관 신청이 접수되었습니다. (접수 순번 #${firstQueue})`,
    });
    this.notificationService.notify({
      userId: venue.partner_id,
      bookingId: createdBookingId,
      eventType: 'NEW_BOOKING_APPLICATION',
      title: `[신규 대관 접수] ${venue.name_ko}`,
      body: `'${input.performanceTitle}' 신규 대관 신청(#${firstQueue})이 도착했습니다. 서류 심사를 진행해주세요.`,
    });

    return {
      booking: this.formatBookingDetail(createdBookingId),
      queueNumbers,
    };
  }

  listBookings(
    user: AuthenticatedUser,
    filters?: { status?: string; venueId?: number; region?: string },
  ): Array<Record<string, unknown>> {
    const where: string[] = ['1 = 1'];
    const params: unknown[] = [];

    if (user.role === 'PLANNER') {
      where.push('b.planner_id = ?');
      params.push(user.id);
    } else if (user.role === 'PARTNER') {
      where.push('v.partner_id = ?');
      params.push(user.id);
    }

    if (filters?.status) {
      where.push('b.status = ?');
      params.push(filters.status);
    }
    if (filters?.venueId) {
      where.push('b.venue_id = ?');
      params.push(filters.venueId);
    }
    if (filters?.region) {
      where.push('(rz.code = ? OR rz.name_ko = ?)');
      params.push(filters.region, filters.region);
    }

    // Partners see applications sorted by FIFO queue_number ASC
    const orderBy =
      user.role === 'PARTNER'
        ? 'min_queue_number ASC, b.created_at ASC, b.id ASC'
        : 'b.created_at DESC, b.id DESC';

    const rows = this.db
      .prepare(
        `SELECT b.id,
                COALESCE((SELECT MIN(r.queue_number) FROM booking_slot_requests r WHERE r.booking_id = b.id), 1) AS min_queue_number
         FROM booking_applications b
         JOIN venues v ON v.id = b.venue_id
         JOIN region_zones rz ON rz.id = v.region_zone_id
         WHERE ${where.join(' AND ')}
         ORDER BY ${orderBy}`,
      )
      .all(...params) as Array<{ id: number; min_queue_number: number }>;

    return rows.map((r) => this.formatBookingDetail(r.id));
  }

  getBooking(bookingId: number, user: AuthenticatedUser): Record<string, unknown> {
    const row = this.loadBookingRow(bookingId);
    assertBookingAccess(user, { plannerId: row.planner_id, venuePartnerId: row.venue_partner_id });
    return this.formatBookingDetail(bookingId);
  }

  uploadDocument(
    bookingId: number,
    user: AuthenticatedUser,
    docType: string,
    file: Express.Multer.File,
    supplementNote?: string,
  ): { document: Record<string, unknown>; booking: Record<string, unknown> } {
    const row = this.loadBookingRow(bookingId);
    if (user.role !== 'ADMIN' && row.planner_id !== user.id) {
      throw forbidden('본인의 대관 신청에만 서류를 업로드할 수 있습니다.', 'FORBIDDEN');
    }

    const uploadableStatuses: readonly BookingStatus[] = [
      'SUBMITTED',
      'UNDER_REVIEW',
      'SUPPLEMENT_REQUESTED',
      'CONDITIONALLY_APPROVED',
    ];
    if (!uploadableStatuses.includes(row.status)) {
      throw conflict(
        `현재 상태('${row.status}')에서는 서류를 추가하거나 보완 업로드할 수 없습니다.`,
        'INVALID_DOCUMENT_UPLOAD_STATE',
      );
    }

    const stored = persistUploadedFile(file, this.config.UPLOAD_DIR, 'bookings');
    let insertedDocId = 0;
    let resubmitted = false;

    try {
      runInImmediateTransaction(this.db, () => {
        const current = this.db
          .prepare('SELECT status FROM booking_applications WHERE id = ?')
          .get(bookingId) as { status: BookingStatus };

        const verRow = this.db
          .prepare(
            'SELECT COALESCE(MAX(version), 0) AS max_ver FROM booking_documents WHERE booking_id = ? AND doc_type = ?',
          )
          .get(bookingId, docType) as { max_ver: number };
        const nextVersion = verRow.max_ver + 1;

        const docRes = this.db
          .prepare(
            `INSERT INTO booking_documents (
              booking_id, doc_type, version, original_filename, stored_filename,
              mime_type, file_size_bytes, checksum_sha256, supplement_note, uploaded_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            bookingId,
            docType,
            nextVersion,
            stored.originalFilename,
            stored.relativePath,
            stored.mimeType,
            stored.fileSizeBytes,
            stored.checksumSha256,
            supplementNote ?? null,
            user.id,
          );
        insertedDocId = Number(docRes.lastInsertRowid);

        if (current.status === 'SUPPLEMENT_REQUESTED' && user.role === 'PLANNER') {
          const check = evaluateTransition({
            from: current.status,
            action: 'RESUBMIT_SUPPLEMENT',
            actorRole: user.role,
          });
          if (check.ok) {
            this.db
              .prepare(
                `UPDATE booking_applications
                 SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE id = ?`,
              )
              .run(check.nextStatus, bookingId);

            this.db
              .prepare(
                `INSERT INTO booking_status_history (
                  booking_id, from_status, to_status, actor_id, actor_role, action, reason
                ) VALUES (?, ?, ?, ?, ?, 'RESUBMIT_SUPPLEMENT', ?)`,
              )
              .run(
                bookingId,
                current.status,
                check.nextStatus,
                user.id,
                user.role,
                supplementNote ?? `보완 서류 재업로드 (${docType} v${nextVersion})`,
              );
            resubmitted = true;
          }
        }
      });
    } catch (err) {
      try {
        fs.unlinkSync(stored.absolutePath);
      } catch {
        // ignore
      }
      throw err;
    }

    if (resubmitted) {
      this.notificationService.notify({
        userId: row.venue_partner_id,
        bookingId,
        eventType: 'SUPPLEMENT_RESUBMITTED',
        title: `[보완 서류 제출] ${row.venue_name_ko}`,
        body: `'${row.performance_title}' 보완 서류가 재업로드되어 서류 심사 중 상태로 전환되었습니다.`,
      });
    }

    const docRow = this.db
      .prepare('SELECT * FROM booking_documents WHERE id = ?')
      .get(insertedDocId) as {
      id: number;
      doc_type: string;
      version: number;
      original_filename: string;
      mime_type: string;
      file_size_bytes: number;
      checksum_sha256: string;
      supplement_note: string | null;
      uploaded_by: number;
      uploaded_at: string;
    };

    return {
      document: {
        id: docRow.id,
        docType: docRow.doc_type,
        version: docRow.version,
        originalFilename: docRow.original_filename,
        mimeType: docRow.mime_type,
        fileSizeBytes: docRow.file_size_bytes,
        checksumSha256: docRow.checksum_sha256,
        supplementNote: docRow.supplement_note,
        uploadedBy: docRow.uploaded_by,
        uploadedAt: docRow.uploaded_at,
        downloadUrl: `/api/bookings/${bookingId}/documents/${docRow.id}`,
      },
      booking: this.formatBookingDetail(bookingId),
    };
  }

  getDocumentForDownload(
    bookingId: number,
    docId: number,
    user: AuthenticatedUser,
  ): { absolutePath: string; originalFilename: string; mimeType: string } {
    const row = this.loadBookingRow(bookingId);
    assertBookingAccess(user, { plannerId: row.planner_id, venuePartnerId: row.venue_partner_id });

    const doc = this.db
      .prepare('SELECT * FROM booking_documents WHERE id = ? AND booking_id = ?')
      .get(docId, bookingId) as
      | {
          stored_filename: string;
          original_filename: string;
          mime_type: string;
        }
      | undefined;

    if (!doc) {
      throw notFound('첨부 서류를 찾을 수 없습니다.', 'DOCUMENT_NOT_FOUND');
    }

    const absolutePath = path.isAbsolute(doc.stored_filename)
      ? doc.stored_filename
      : path.resolve(this.config.UPLOAD_DIR, doc.stored_filename);

    if (!fs.existsSync(absolutePath)) {
      throw notFound('저장된 서류 파일을 찾을 수 없습니다.', 'DOCUMENT_FILE_MISSING');
    }

    return {
      absolutePath,
      originalFilename: doc.original_filename,
      mimeType: doc.mime_type,
    };
  }

  transitionBooking(
    bookingId: number,
    user: AuthenticatedUser,
    input: {
      action: BookingAction;
      reason?: string;
      conditions?: string;
      paymentDeadlineBusinessDays?: number;
    },
  ): Record<string, unknown> {
    const row = this.loadBookingRow(bookingId);
    assertBookingAccess(user, { plannerId: row.planner_id, venuePartnerId: row.venue_partner_id });

    const holidays = this.getHolidaysSet();
    let nextStatus: BookingStatus = row.status;

    runInImmediateTransaction(this.db, () => {
      const fresh = this.db
        .prepare('SELECT status FROM booking_applications WHERE id = ?')
        .get(bookingId) as { status: BookingStatus };

      const evaluation = evaluateTransition({
        from: fresh.status,
        action: input.action,
        actorRole: user.role,
        reason: input.reason,
        conditions: input.conditions,
      });

      if (!evaluation.ok) {
        throw new AppError(evaluation.httpStatus, evaluation.errorCode, evaluation.message);
      }

      nextStatus = evaluation.nextStatus;
      const now = new Date();
      const nowIso = now.toISOString();

      if (nextStatus === 'APPROVED') {
        const deadlineDays =
          input.paymentDeadlineBusinessDays ?? row.venue_payment_deadline_business_days ?? 3;
        const deadline = addKoreanBusinessDays(now, deadlineDays, holidays);
        this.db
          .prepare(
            `UPDATE booking_applications
             SET status = ?,
                 approved_at = ?,
                 payment_due_at = ?,
                 conditions_accepted_at = CASE WHEN ? = 'ACCEPT_CONDITIONS' THEN ? ELSE conditions_accepted_at END,
                 review_comment = COALESCE(?, review_comment),
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(
            nextStatus,
            nowIso,
            deadline.utcIso,
            input.action,
            nowIso,
            input.reason ?? null,
            nowIso,
            bookingId,
          );
      } else if (nextStatus === 'SUPPLEMENT_REQUESTED') {
        this.db
          .prepare(
            `UPDATE booking_applications
             SET status = ?, supplement_request_reason = ?, review_comment = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(nextStatus, input.reason ?? null, input.reason ?? null, nowIso, bookingId);
      } else if (nextStatus === 'CONDITIONALLY_APPROVED') {
        this.db
          .prepare(
            `UPDATE booking_applications
             SET status = ?, conditional_terms = ?, review_comment = COALESCE(?, review_comment), updated_at = ?
             WHERE id = ?`,
          )
          .run(nextStatus, input.conditions ?? null, input.reason ?? null, nowIso, bookingId);
      } else if (nextStatus === 'REJECTED' || nextStatus === 'CANCELLED') {
        this.db
          .prepare(
            `UPDATE booking_applications
             SET status = ?,
                 rejection_reason = CASE WHEN ? = 'REJECTED' THEN ? ELSE rejection_reason END,
                 cancelled_at = ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(nextStatus, nextStatus, input.reason ?? null, nowIso, nowIso, bookingId);

        const reqSlots = this.db
          .prepare('SELECT venue_id, slot_date, time_slot FROM booking_slot_requests WHERE booking_id = ?')
          .all(bookingId) as Array<{ venue_id: number; slot_date: string; time_slot: AtomicTimeSlot }>;

        this.releaseSlotsIfNoActiveQueue(
          reqSlots.map((s) => ({
            venueId: s.venue_id,
            slotDate: s.slot_date,
            timeSlot: s.time_slot,
          })),
        );
      } else {
        this.db
          .prepare(
            `UPDATE booking_applications
             SET status = ?, review_comment = COALESCE(?, review_comment), updated_at = ?
             WHERE id = ?`,
          )
          .run(nextStatus, input.reason ?? null, nowIso, bookingId);
      }

      this.db
        .prepare(
          `INSERT INTO booking_status_history (
            booking_id, from_status, to_status, actor_id, actor_role, action, reason
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          bookingId,
          fresh.status,
          nextStatus,
          user.id,
          user.role,
          input.action,
          input.reason ?? input.conditions ?? null,
        );
    });

    this.scheduleService.invalidateVenueScheduleCache(row.venue_id);

    // Emit status change notifications
    if (nextStatus === 'SUPPLEMENT_REQUESTED') {
      this.notificationService.notify({
        userId: row.planner_id,
        bookingId,
        eventType: 'SUPPLEMENT_REQUESTED',
        title: `[서류 보완 요청] ${row.venue_name_ko}`,
        body: `'${row.performance_title}' 보완 요청 사유: ${input.reason ?? ''}`,
      });
    } else if (nextStatus === 'CONDITIONALLY_APPROVED') {
      this.notificationService.notify({
        userId: row.planner_id,
        bookingId,
        eventType: 'CONDITIONALLY_APPROVED',
        title: `[조건부 승인] ${row.venue_name_ko}`,
        body: `'${row.performance_title}' 조건부 승인 조건: ${input.conditions ?? ''}`,
      });
    } else if (nextStatus === 'APPROVED') {
      this.notificationService.notify({
        userId: row.planner_id,
        bookingId,
        eventType: 'BOOKING_APPROVED',
        title: `[대관 승인 완료] ${row.venue_name_ko}`,
        body: `'${row.performance_title}' 대관이 승인되었습니다. 기한 내 전자서명 및 결제를 완료해주세요.`,
      });
      if (input.action === 'ACCEPT_CONDITIONS') {
        this.notificationService.notify({
          userId: row.venue_partner_id,
          bookingId,
          eventType: 'CONDITIONS_ACCEPTED',
          title: `[조건부 승인 수락] ${row.venue_name_ko}`,
          body: `기획자가 '${row.performance_title}' 조건부 승인 조건을 수락했습니다.`,
        });
      }
    } else if (nextStatus === 'REJECTED') {
      this.notificationService.notify({
        userId: row.planner_id,
        bookingId,
        eventType: 'BOOKING_REJECTED',
        title: `[대관 반려 안내] ${row.venue_name_ko}`,
        body: `'${row.performance_title}' 대관 신청이 반려되었습니다. 사유: ${input.reason ?? ''}`,
      });
    } else if (nextStatus === 'CANCELLED') {
      this.notificationService.notify({
        userId: row.venue_partner_id,
        bookingId,
        eventType: 'BOOKING_CANCELLED',
        title: `[대관 신청 취소] ${row.venue_name_ko}`,
        body: `기획자가 '${row.performance_title}' 대관 신청을 취소했습니다.`,
      });
    } else if (nextStatus === 'UNDER_REVIEW') {
      this.notificationService.notify({
        userId: row.planner_id,
        bookingId,
        eventType: 'BOOKING_UNDER_REVIEW',
        title: `[서류 심사 시작] ${row.venue_name_ko}`,
        body: `'${row.performance_title}' 대관 신청의 서류 심사가 시작되었습니다.`,
      });
    }

    return this.formatBookingDetail(bookingId);
  }

  /**
   * Idempotent maintenance sweep (F-15 & F-16):
   * 1) Auto-cancels expired APPROVED/CONTRACT_SIGNED/PAYMENT_PENDING bookings past payment_due_at
   * 2) Sends D-day reminders for CONFIRMED bookings upcoming within 3 days
   */
  runMaintenance(asOfIso?: string): {
    expiredCount: number;
    dDayRemindersSent: number;
    asOf: string;
  } {
    const asOfDate = asOfIso ? new Date(asOfIso) : new Date();
    if (Number.isNaN(asOfDate.getTime())) {
      throw badRequest('유효하지 않은 asOf 일시 형식입니다.', 'INVALID_AS_OF');
    }
    const nowIso = asOfDate.toISOString();

    const expiredRows = this.db
      .prepare(
        `SELECT b.id, b.venue_id, b.planner_id, b.performance_title, b.status,
                v.name_ko AS venue_name_ko, v.partner_id AS venue_partner_id
         FROM booking_applications b
         JOIN venues v ON v.id = b.venue_id
         WHERE b.status IN (${this.expirableStatusPlaceholders})
           AND b.payment_due_at IS NOT NULL
           AND b.payment_due_at <= ?`,
      )
      .all(...EXPIRABLE_BOOKING_STATUSES, nowIso) as Array<{
      id: number;
      venue_id: number;
      planner_id: number;
      performance_title: string;
      status: BookingStatus;
      venue_name_ko: string;
      venue_partner_id: number;
    }>;

    const expiredIds: number[] = [];
    const affectedVenues = new Set<number>();

    if (expiredRows.length > 0) {
      runInImmediateTransaction(this.db, () => {
        for (const row of expiredRows) {
          const fresh = this.db
            .prepare('SELECT status FROM booking_applications WHERE id = ?')
            .get(row.id) as { status: BookingStatus } | undefined;
          if (!fresh || !(EXPIRABLE_BOOKING_STATUSES as readonly string[]).includes(fresh.status)) {
            continue;
          }

          this.db
            .prepare(
              `UPDATE booking_applications
               SET status = 'AUTO_CANCELLED',
                   cancelled_at = ?,
                   rejection_reason = '계약 및 결제 기한 만료로 인한 자동 취소',
                   updated_at = ?
               WHERE id = ?`,
            )
            .run(nowIso, nowIso, row.id);

          this.db
            .prepare(
              `INSERT INTO booking_status_history (
                booking_id, from_status, to_status, actor_id, actor_role, action, reason
              ) VALUES (?, ?, 'AUTO_CANCELLED', NULL, 'SYSTEM', 'AUTO_CANCEL', '결제 기한 만료 자동 취소')`,
            )
            .run(row.id, fresh.status);

          const reqSlots = this.db
            .prepare('SELECT venue_id, slot_date, time_slot FROM booking_slot_requests WHERE booking_id = ?')
            .all(row.id) as Array<{ venue_id: number; slot_date: string; time_slot: AtomicTimeSlot }>;

          this.releaseSlotsIfNoActiveQueue(
            reqSlots.map((s) => ({
              venueId: s.venue_id,
              slotDate: s.slot_date,
              timeSlot: s.time_slot,
            })),
          );

          expiredIds.push(row.id);
          affectedVenues.add(row.venue_id);
        }
      });

      for (const vId of affectedVenues) {
        this.scheduleService.invalidateVenueScheduleCache(vId);
      }

      for (const row of expiredRows) {
        if (!expiredIds.includes(row.id)) continue;
        this.notificationService.notify({
          userId: row.planner_id,
          bookingId: row.id,
          eventType: 'BOOKING_AUTO_CANCELLED',
          title: `[기한 만료 자동 취소] ${row.venue_name_ko}`,
          body: `'${row.performance_title}' 계약/결제 기한이 만료되어 대관 신청이 자동 취소되었습니다.`,
        });
        this.notificationService.notify({
          userId: row.venue_partner_id,
          bookingId: row.id,
          eventType: 'BOOKING_AUTO_CANCELLED',
          title: `[기한 만료 자동 취소] ${row.venue_name_ko}`,
          body: `'${row.performance_title}' 대관 신청이 기한 만료로 자동 취소되었습니다.`,
        });
      }
    }

    // D-day reminders for CONFIRMED bookings whose first performance date is within [today, today+3] KST
    const todayKst = toKstDateString(asOfDate);
    const windowEndKst = addCalendarDays(todayKst, 3);

    const dDayRows = this.db
      .prepare(
        `SELECT b.id, b.planner_id, b.performance_title, v.name_ko AS venue_name_ko,
                v.partner_id AS venue_partner_id, MIN(r.slot_date) AS first_date
         FROM booking_applications b
         JOIN venues v ON v.id = b.venue_id
         JOIN booking_slot_requests r ON r.booking_id = b.id
         WHERE b.status = 'CONFIRMED'
           AND b.d_day_reminded_at IS NULL
         GROUP BY b.id
         HAVING first_date >= ? AND first_date <= ?`,
      )
      .all(todayKst, windowEndKst) as Array<{
      id: number;
      planner_id: number;
      performance_title: string;
      venue_name_ko: string;
      venue_partner_id: number;
      first_date: string;
    }>;

    let dDayRemindersSent = 0;
    for (const row of dDayRows) {
      this.db
        .prepare('UPDATE booking_applications SET d_day_reminded_at = ? WHERE id = ?')
        .run(nowIso, row.id);

      this.notificationService.notify({
        userId: row.planner_id,
        bookingId: row.id,
        eventType: 'D_DAY_REMINDER',
        title: `[공연 일정 리마인더] ${row.venue_name_ko}`,
        body: `'${row.performance_title}' 대관 시작일(${row.first_date})이 임박했습니다. 무대 셋업 및 반입 일정을 점검해주세요.`,
      });
      this.notificationService.notify({
        userId: row.venue_partner_id,
        bookingId: row.id,
        eventType: 'D_DAY_REMINDER',
        title: `[대관 일정 리마인더] ${row.venue_name_ko}`,
        body: `'${row.performance_title}' 확정 대관(${row.first_date}) 준비를 확인해주세요.`,
      });
      dDayRemindersSent += 1;
    }

    return {
      expiredCount: expiredIds.length,
      dDayRemindersSent,
      asOf: nowIso,
    };
  }
}
