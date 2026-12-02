import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ACTIVE_BOOKING_STATUSES,
  type AtomicTimeSlot,
  type BookingStatus,
  type PaymentMethod,
  type PaymentType,
} from '@venue/shared';
import type { ESignAdapter } from '../adapters/esign.js';
import type { PaymentGatewayAdapter } from '../adapters/payment.js';
import type { AppConfig } from '../config/env.js';
import { runInImmediateTransaction, type DbInstance } from '../db/connection.js';
import type { AuthenticatedUser } from '../middleware/auth.js';
import { conflict, forbidden, notFound } from '../middleware/errorHandler.js';
import { assertBookingAccess } from '../middleware/rbac.js';
import { FieldCipher } from '../security/crypto.js';
import { AUTO_REJECT_COMPETING_REASON, BookingService } from './booking.service.js';
import { NotificationService } from './notification.service.js';
import { ScheduleService } from './schedule.service.js';

interface BookingHeaderRow {
  id: number;
  application_no: string;
  venue_id: number;
  planner_id: number;
  performance_title: string;
  host_org: string;
  organizer_org: string;
  status: BookingStatus;
  base_fee_krw: number;
  ancillary_fee_krw: number;
  subtotal_krw: number;
  vat_krw: number;
  total_fee_krw: number;
  deposit_fee_krw: number;
  payment_due_at: string | null;
  venue_name_ko: string;
  venue_partner_id: number;
  venue_road_address: string;
}

export class ContractPaymentService {
  private readonly activeStatusPlaceholders = ACTIVE_BOOKING_STATUSES.map(() => '?').join(', ');

  constructor(
    private readonly db: DbInstance,
    private readonly config: AppConfig,
    private readonly cipher: FieldCipher,
    private readonly esignAdapter: ESignAdapter,
    private readonly paymentAdapter: PaymentGatewayAdapter,
    private readonly bookingService: BookingService,
    private readonly scheduleService: ScheduleService,
    private readonly notificationService: NotificationService,
  ) {}

  private loadHeader(bookingId: number): BookingHeaderRow {
    const row = this.db
      .prepare(
        `SELECT b.id, b.application_no, b.venue_id, b.planner_id, b.performance_title,
                b.host_org, b.organizer_org, b.status,
                b.base_fee_krw, b.ancillary_fee_krw, b.subtotal_krw, b.vat_krw,
                b.total_fee_krw, b.deposit_fee_krw, b.payment_due_at,
                v.name_ko AS venue_name_ko, v.partner_id AS venue_partner_id,
                v.road_address AS venue_road_address
         FROM booking_applications b
         JOIN venues v ON v.id = b.venue_id
         WHERE b.id = ?`,
      )
      .get(bookingId) as BookingHeaderRow | undefined;

    if (!row) {
      throw notFound('대관 신청을 찾을 수 없습니다.', 'BOOKING_NOT_FOUND');
    }
    return row;
  }

  async signContract(
    bookingId: number,
    user: AuthenticatedUser,
    input: { signerName: string; signatureData: string },
  ): Promise<{ contract: Record<string, unknown>; booking: Record<string, unknown> }> {
    const header = this.loadHeader(bookingId);
    if (user.role !== 'ADMIN' && header.planner_id !== user.id) {
      throw forbidden('본인의 대관 신청 계약서에만 서명할 수 있습니다.', 'FORBIDDEN');
    }

    if (header.status !== 'APPROVED') {
      throw conflict(
        `현재 상태('${header.status}')에서는 계약서 전자서명을 진행할 수 없습니다. 승인 완료(APPROVED) 상태에서만 가능합니다.`,
        'INVALID_CONTRACT_STATE',
      );
    }

    const slotRows = this.db
      .prepare(
        'SELECT slot_date, requested_slot_type FROM booking_slot_requests WHERE booking_id = ? GROUP BY slot_date, requested_slot_type ORDER BY slot_date ASC',
      )
      .all(bookingId) as Array<{ slot_date: string; requested_slot_type: string }>;
    const slotsSummary = slotRows.map((s) => `${s.slot_date} (${s.requested_slot_type})`).join(', ');
    const signedAtIso = new Date().toISOString();

    const artifact = await this.esignAdapter.createAndSignContract({
      bookingId,
      applicationNo: header.application_no,
      venueNameKo: header.venue_name_ko,
      venueRoadAddress: header.venue_road_address,
      performanceTitle: header.performance_title,
      hostOrg: header.host_org,
      organizerOrg: header.organizer_org,
      slotsSummary,
      baseFeeKrw: header.base_fee_krw,
      ancillaryFeeKrw: header.ancillary_fee_krw,
      vatKrw: header.vat_krw,
      totalFeeKrw: header.total_fee_krw,
      depositFeeKrw: header.deposit_fee_krw,
      signerName: input.signerName,
      signatureData: input.signatureData,
      signedAtIso,
    });

    const sigEnc = this.cipher.encrypt(input.signatureData);

    try {
      runInImmediateTransaction(this.db, () => {
        const fresh = this.db
          .prepare('SELECT status FROM booking_applications WHERE id = ?')
          .get(bookingId) as { status: BookingStatus };
        if (fresh.status !== 'APPROVED') {
          throw conflict('이미 계약서 서명이 완료되었거나 상태가 변경되었습니다.', 'INVALID_CONTRACT_STATE');
        }

        this.db
          .prepare(
            `INSERT INTO contracts (
              booking_id, provider, external_document_id, status, signer_name,
              signature_data_enc, contract_hash_sha256, signed_pdf_path, signed_at, expires_at
            ) VALUES (?, ?, ?, 'SIGNED', ?, ?, ?, ?, ?, ?)
            ON CONFLICT(booking_id) DO UPDATE SET
              external_document_id = excluded.external_document_id,
              status = 'SIGNED',
              signer_name = excluded.signer_name,
              signature_data_enc = excluded.signature_data_enc,
              contract_hash_sha256 = excluded.contract_hash_sha256,
              signed_pdf_path = excluded.signed_pdf_path,
              signed_at = excluded.signed_at,
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
          )
          .run(
            bookingId,
            artifact.provider,
            artifact.externalDocumentId,
            input.signerName,
            sigEnc,
            artifact.contractHashSha256,
            artifact.relativePdfPath,
            signedAtIso,
            header.payment_due_at,
          );

        const verRow = this.db
          .prepare(
            "SELECT COALESCE(MAX(version), 0) AS max_ver FROM booking_documents WHERE booking_id = ? AND doc_type = 'SIGNED_CONTRACT'",
          )
          .get(bookingId) as { max_ver: number };

        this.db
          .prepare(
            `INSERT INTO booking_documents (
              booking_id, doc_type, version, original_filename, stored_filename,
              mime_type, file_size_bytes, checksum_sha256, uploaded_by
            ) VALUES (?, 'SIGNED_CONTRACT', ?, ?, ?, 'application/pdf', ?, ?, ?)`,
          )
          .run(
            bookingId,
            verRow.max_ver + 1,
            `대관계약서_${header.application_no}.pdf`,
            artifact.relativePdfPath,
            artifact.fileSizeBytes,
            artifact.contractHashSha256,
            user.id,
          );

        this.db
          .prepare(
            `UPDATE booking_applications
             SET status = 'CONTRACT_SIGNED', updated_at = ?
             WHERE id = ?`,
          )
          .run(signedAtIso, bookingId);

        this.db
          .prepare(
            `INSERT INTO booking_status_history (
              booking_id, from_status, to_status, actor_id, actor_role, action, reason
            ) VALUES (?, 'APPROVED', 'CONTRACT_SIGNED', ?, ?, 'SIGN_CONTRACT', ?)`,
          )
          .run(bookingId, user.id, user.role, `전자서명 완료 (서명자: ${input.signerName})`);
      });
    } catch (err) {
      try {
        fs.unlinkSync(artifact.absolutePdfPath);
      } catch {
        // ignore
      }
      throw err;
    }

    this.notificationService.notify({
      userId: header.venue_partner_id,
      bookingId,
      eventType: 'CONTRACT_SIGNED',
      title: `[전자계약 서명 완료] ${header.venue_name_ko}`,
      body: `'${header.performance_title}' 대관 전자계약서 서명이 완료되었습니다.`,
    });

    const booking = this.bookingService.formatBookingDetail(bookingId);
    return {
      contract: booking.contract as Record<string, unknown>,
      booking,
    };
  }

  getSignedContractPdf(
    bookingId: number,
    user: AuthenticatedUser,
  ): { absolutePath: string; filename: string } {
    const header = this.loadHeader(bookingId);
    assertBookingAccess(user, { plannerId: header.planner_id, venuePartnerId: header.venue_partner_id });

    const contract = this.db
      .prepare('SELECT signed_pdf_path FROM contracts WHERE booking_id = ?')
      .get(bookingId) as { signed_pdf_path: string | null } | undefined;

    if (!contract || !contract.signed_pdf_path) {
      throw notFound('서명된 계약서 PDF가 존재하지 않습니다.', 'CONTRACT_PDF_NOT_FOUND');
    }

    const absolutePath = path.isAbsolute(contract.signed_pdf_path)
      ? contract.signed_pdf_path
      : path.resolve(this.config.UPLOAD_DIR, contract.signed_pdf_path);

    if (!fs.existsSync(absolutePath)) {
      throw notFound('계약서 PDF 파일을 찾을 수 없습니다.', 'CONTRACT_PDF_MISSING');
    }

    return {
      absolutePath,
      filename: `대관계약서_${header.application_no}.pdf`,
    };
  }

  processBookingPayment(
    bookingId: number,
    user: AuthenticatedUser,
    input: { method: PaymentMethod; paymentType: PaymentType; idempotencyKey?: string },
  ): { payment: Record<string, unknown>; booking: Record<string, unknown>; idempotentReplay: boolean } {
    const header = this.loadHeader(bookingId);
    if (user.role !== 'ADMIN' && header.planner_id !== user.id) {
      throw forbidden('본인의 대관 신청에만 결제를 진행할 수 있습니다.', 'FORBIDDEN');
    }

    const idemKey = input.idempotencyKey ?? `pay-${bookingId}-${crypto.randomBytes(8).toString('hex')}`;

    // Idempotency fast check
    if (input.idempotencyKey) {
      const existingPay = this.db
        .prepare('SELECT * FROM payments WHERE idempotency_key = ?')
        .get(input.idempotencyKey) as
        | {
            id: number;
            booking_id: number;
            payment_type: string;
            method: string;
            pg_provider: string;
            pg_transaction_id: string;
            idempotency_key: string;
            amount_krw: number;
            status: string;
            settlement_status: string;
            receipt_no: string | null;
            paid_at: string | null;
          }
        | undefined;

      if (existingPay) {
        if (existingPay.booking_id !== bookingId) {
          throw conflict('다른 대관 신청에서 이미 사용된 결제 멱등성 키입니다.', 'IDEMPOTENCY_KEY_CONFLICT');
        }
        return {
          payment: {
            id: existingPay.id,
            bookingId: existingPay.booking_id,
            paymentType: existingPay.payment_type,
            method: existingPay.method,
            pgProvider: existingPay.pg_provider,
            pgTransactionId: existingPay.pg_transaction_id,
            idempotencyKey: existingPay.idempotency_key,
            amountKrw: existingPay.amount_krw,
            status: existingPay.status,
            settlementStatus: existingPay.settlement_status,
            receiptNo: existingPay.receipt_no,
            paidAt: existingPay.paid_at,
          },
          booking: this.bookingService.formatBookingDetail(bookingId),
          idempotentReplay: true,
        };
      }
    }

    if (header.status !== 'CONTRACT_SIGNED' && header.status !== 'PAYMENT_PENDING') {
      throw conflict(
        `현재 상태('${header.status}')에서는 결제를 진행할 수 없습니다. 전자서명 완료(CONTRACT_SIGNED) 후 결제해주세요.`,
        'INVALID_PAYMENT_STATE',
      );
    }

    const amountKrw =
      input.paymentType === 'DEPOSIT' ? header.deposit_fee_krw : header.total_fee_krw;

    // Perform sandbox PG authorization
    const pgResult = this.paymentAdapter.processPayment({
      bookingId,
      applicationNo: header.application_no,
      method: input.method,
      paymentType: input.paymentType,
      amountKrw,
      idempotencyKey: idemKey,
    });

    const virtualAccEnc = this.cipher.encryptNullable(pgResult.virtualAccountInfo);

    const rejectedCompetitors: Array<{
      id: number;
      plannerId: number;
      performanceTitle: string;
    }> = [];

    let paymentId = 0;
    let lockConflict = false;
    let idempotentReplay = false;
    let replayPaymentId = 0;

    runInImmediateTransaction(this.db, () => {
      // Re-check idempotency inside lock
      if (input.idempotencyKey) {
        const dup = this.db
          .prepare('SELECT id, booking_id FROM payments WHERE idempotency_key = ?')
          .get(input.idempotencyKey) as { id: number; booking_id: number } | undefined;
        if (dup) {
          if (dup.booking_id !== bookingId) {
            throw conflict('이미 사용된 결제 멱등성 키입니다.', 'IDEMPOTENCY_KEY_CONFLICT');
          }
          idempotentReplay = true;
          replayPaymentId = dup.id;
          return;
        }
      }

      const fresh = this.db
        .prepare('SELECT status FROM booking_applications WHERE id = ?')
        .get(bookingId) as { status: BookingStatus };

      if (fresh.status !== 'CONTRACT_SIGNED' && fresh.status !== 'PAYMENT_PENDING') {
        lockConflict = true;
        return;
      }

      const mySlots = this.db
        .prepare('SELECT venue_id, slot_date, time_slot FROM booking_slot_requests WHERE booking_id = ?')
        .all(bookingId) as Array<{ venue_id: number; slot_date: string; time_slot: AtomicTimeSlot }>;

      // Check if any slot is blocked by HOUSE_EVENT / MAINTENANCE or already locked
      const checkSlotStmt = this.db.prepare(
        `SELECT status, block_source, confirmed_booking_id
         FROM venue_schedule_slots
         WHERE venue_id = ? AND slot_date = ? AND time_slot = ?`,
      );
      const checkLockStmt = this.db.prepare(
        `SELECT booking_id FROM confirmed_slot_locks
         WHERE venue_id = ? AND slot_date = ? AND time_slot = ?`,
      );

      for (const s of mySlots) {
        const existingLock = checkLockStmt.get(s.venue_id, s.slot_date, s.time_slot);
        const slotRow = checkSlotStmt.get(s.venue_id, s.slot_date, s.time_slot) as
          | { status: string; block_source: string; confirmed_booking_id: number | null }
          | undefined;

        if (
          existingLock ||
          (slotRow &&
            (slotRow.status === 'OCCUPIED' ||
              slotRow.block_source !== 'NONE' ||
              slotRow.confirmed_booking_id !== null))
        ) {
          lockConflict = true;
          return;
        }
      }

      // Acquire hard UNIQUE slot locks in confirmed_slot_locks
      const insertLockStmt = this.db.prepare(
        `INSERT INTO confirmed_slot_locks (venue_id, slot_date, time_slot, booking_id)
         VALUES (?, ?, ?, ?)`,
      );
      for (const s of mySlots) {
        insertLockStmt.run(s.venue_id, s.slot_date, s.time_slot, bookingId);
      }

      // Record PAID payment
      const payRes = this.db
        .prepare(
          `INSERT INTO payments (
            booking_id, payment_type, method, pg_provider, pg_transaction_id, idempotency_key,
            amount_krw, base_fee_krw, ancillary_fee_krw, vat_krw,
            status, settlement_status, virtual_account_info_enc, receipt_no, paid_at, settled_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PAID', 'SETTLED', ?, ?, ?, ?)`,
        )
        .run(
          bookingId,
          input.paymentType,
          input.method,
          pgResult.pgProvider,
          pgResult.pgTransactionId,
          idemKey,
          amountKrw,
          header.base_fee_krw,
          header.ancillary_fee_krw,
          header.vat_krw,
          virtualAccEnc,
          pgResult.receiptNo,
          pgResult.paidAtIso,
          pgResult.paidAtIso,
        );
      paymentId = Number(payRes.lastInsertRowid);

      // Transition booking to CONFIRMED
      this.db
        .prepare(
          `UPDATE booking_applications
           SET status = 'CONFIRMED', confirmed_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(pgResult.paidAtIso, pgResult.paidAtIso, bookingId);

      // Update contract status to COMPLETED
      this.db
        .prepare(
          `UPDATE contracts SET status = 'COMPLETED', updated_at = ? WHERE booking_id = ?`,
        )
        .run(pgResult.paidAtIso, bookingId);

      this.db
        .prepare(
          `INSERT INTO booking_status_history (
            booking_id, from_status, to_status, actor_id, actor_role, action, reason
          ) VALUES (?, ?, 'CONFIRMED', ?, ?, 'CONFIRM_PAYMENT', ?)`,
        )
        .run(
          bookingId,
          fresh.status,
          user.id,
          user.role,
          `${input.method} ${input.paymentType} 결제 완료 (${amountKrw.toLocaleString('ko-KR')}원)`,
        );

      // Mark venue_schedule_slots as OCCUPIED
      const upsertOccupiedStmt = this.db.prepare(
        `INSERT INTO venue_schedule_slots (
          venue_id, slot_date, time_slot, status, block_source, block_title, confirmed_booking_id
        ) VALUES (?, ?, ?, 'OCCUPIED', 'CONFIRMED_BOOKING', ?, ?)
        ON CONFLICT(venue_id, slot_date, time_slot) DO UPDATE SET
          status = 'OCCUPIED',
          block_source = 'CONFIRMED_BOOKING',
          block_title = excluded.block_title,
          confirmed_booking_id = excluded.confirmed_booking_id,
          version = venue_schedule_slots.version + 1,
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
      );
      for (const s of mySlots) {
        upsertOccupiedStmt.run(s.venue_id, s.slot_date, s.time_slot, header.performance_title, bookingId);
      }

      // Find all competing active bookings overlapping any locked atomic slot
      const competingIds = new Set<number>();
      const findCompetingStmt = this.db.prepare(
        `SELECT DISTINCT b.id, b.planner_id, b.performance_title, b.status
         FROM booking_slot_requests r
         JOIN booking_applications b ON b.id = r.booking_id
         WHERE r.venue_id = ? AND r.slot_date = ? AND r.time_slot = ?
           AND b.id != ?
           AND b.status IN (${this.activeStatusPlaceholders})`,
      );

      for (const s of mySlots) {
        const comps = findCompetingStmt.all(
          s.venue_id,
          s.slot_date,
          s.time_slot,
          bookingId,
          ...ACTIVE_BOOKING_STATUSES,
        ) as Array<{ id: number; planner_id: number; performance_title: string; status: BookingStatus }>;

        for (const c of comps) {
          if (competingIds.has(c.id)) continue;
          competingIds.add(c.id);

          this.db
            .prepare(
              `UPDATE booking_applications
               SET status = 'REJECTED',
                   rejection_reason = ?,
                   cancelled_at = ?,
                   updated_at = ?
               WHERE id = ?`,
            )
            .run(AUTO_REJECT_COMPETING_REASON, pgResult.paidAtIso, pgResult.paidAtIso, c.id);

          this.db
            .prepare(
              `INSERT INTO booking_status_history (
                booking_id, from_status, to_status, actor_id, actor_role, action, reason
              ) VALUES (?, ?, 'REJECTED', NULL, 'SYSTEM', 'REJECT', ?)`,
            )
            .run(c.id, c.status, AUTO_REJECT_COMPETING_REASON);

          rejectedCompetitors.push({
            id: c.id,
            plannerId: c.planner_id,
            performanceTitle: c.performance_title,
          });
        }
      }

      // Release any non-overlapping slots held by the auto-rejected competitors
      for (const comp of rejectedCompetitors) {
        const compSlots = this.db
          .prepare('SELECT venue_id, slot_date, time_slot FROM booking_slot_requests WHERE booking_id = ?')
          .all(comp.id) as Array<{ venue_id: number; slot_date: string; time_slot: AtomicTimeSlot }>;
        this.bookingService.releaseSlotsIfNoActiveQueue(
          compSlots.map((cs) => ({
            venueId: cs.venue_id,
            slotDate: cs.slot_date,
            timeSlot: cs.time_slot,
          })),
        );
      }
    });

    if (idempotentReplay) {
      const existingPay = this.db
        .prepare('SELECT * FROM payments WHERE id = ?')
        .get(replayPaymentId) as Record<string, unknown>;
      return {
        payment: existingPay,
        booking: this.bookingService.formatBookingDetail(bookingId),
        idempotentReplay: true,
      };
    }

    if (lockConflict) {
      const refund = this.paymentAdapter.refundPayment(
        pgResult.pgTransactionId,
        '선순위 대관 확정으로 인한 자동 환불',
      );
      this.db
        .prepare(
          `INSERT INTO payments (
            booking_id, payment_type, method, pg_provider, pg_transaction_id, idempotency_key,
            amount_krw, base_fee_krw, ancillary_fee_krw, vat_krw,
            status, settlement_status, virtual_account_info_enc, receipt_no,
            refunded_at, refund_reason
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'REFUNDED', 'REFUNDED', ?, ?, ?, ?)`,
        )
        .run(
          bookingId,
          input.paymentType,
          input.method,
          pgResult.pgProvider,
          pgResult.pgTransactionId,
          `${idemKey}:refunded`,
          amountKrw,
          header.base_fee_krw,
          header.ancillary_fee_krw,
          header.vat_krw,
          virtualAccEnc,
          pgResult.receiptNo,
          refund.refundedAtIso,
          refund.reason,
        );

      throw conflict(
        '선순위 대관이 먼저 최종 확정되어 결제가 자동 환불 처리되었습니다.',
        'SLOT_ALREADY_CONFIRMED',
        { refundId: refund.refundId },
      );
    }

    this.scheduleService.invalidateVenueScheduleCache(header.venue_id);

    // Notify winner planner, venue partner, and auto-rejected competitors
    this.notificationService.notify({
      userId: header.planner_id,
      bookingId,
      eventType: 'BOOKING_CONFIRMED',
      title: `[대관 최종 확정] ${header.venue_name_ko}`,
      body: `'${header.performance_title}' 결제가 완료되어 대관이 최종 확정되었습니다. (영수증: ${pgResult.receiptNo})`,
    });
    this.notificationService.notify({
      userId: header.venue_partner_id,
      bookingId,
      eventType: 'BOOKING_CONFIRMED',
      title: `[대관 최종 확정] ${header.venue_name_ko}`,
      body: `'${header.performance_title}' 대관 결제가 완료되어 일정이 최종 확정(점유)되었습니다.`,
    });

    for (const comp of rejectedCompetitors) {
      this.notificationService.notify({
        userId: comp.plannerId,
        bookingId: comp.id,
        eventType: 'BOOKING_AUTO_REJECTED',
        title: `[대관 자동 반려 안내] ${header.venue_name_ko}`,
        body: `'${comp.performanceTitle}' 신청이 ${AUTO_REJECT_COMPETING_REASON} 처리되었습니다.`,
      });
    }

    const booking = this.bookingService.formatBookingDetail(bookingId);
    const payments = booking.payments as Array<Record<string, unknown>>;
    const createdPayment = payments.find((p) => p.id === paymentId) ?? payments[0] ?? {};

    return {
      payment: createdPayment,
      booking,
      idempotentReplay: false,
    };
  }
}
