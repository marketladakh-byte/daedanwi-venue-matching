import ExcelJS from 'exceljs';
import { addCalendarDays, getTodayKst } from '@venue/shared';
import type { AppConfig } from '../config/env.js';
import type { DbInstance } from '../db/connection.js';
import type { AuthenticatedUser } from '../middleware/auth.js';
import { badRequest, notFound } from '../middleware/errorHandler.js';
import { assertVenueOwnerOrAdmin } from '../middleware/rbac.js';
import { renderPdfBuffer } from '../utils/pdf.js';

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function enumerateDates(from: string, to: string): string[] {
  const out: string[] = [];
  let cursor = from;
  let guard = 0;
  while (cursor <= to && guard < 400) {
    out.push(cursor);
    cursor = addCalendarDays(cursor, 1);
    guard += 1;
  }
  return out;
}

export class AnalyticsService {
  constructor(
    private readonly db: DbInstance,
    private readonly config: AppConfig,
  ) {}

  getPartnerAnalytics(
    user: AuthenticatedUser,
    query: { venueId: number; from?: string; to?: string },
  ): {
    venueId: number;
    from: string;
    to: string;
    occupancy: {
      totalPct: number;
      externalRentalPct: number;
      houseEventPct: number;
      occupiedSlots: number;
      externalRentalSlots: number;
      houseEventSlots: number;
      totalSlots: number;
    };
    peerViews: {
      venueDaily: Array<{ date: string; viewCount: number }>;
      regionalAvgDaily: Array<{ date: string; avgViewCount: number }>;
      peerCount: number;
      insufficientPeers: boolean;
    };
    revenue: {
      baseFeeKrw: number;
      ancillaryFeeKrw: number;
      vatKrw: number;
      totalKrw: number;
      settlements: Array<Record<string, unknown>>;
    };
  } {
    const venue = this.db
      .prepare('SELECT id, partner_id, region_zone_id, name_ko FROM venues WHERE id = ?')
      .get(query.venueId) as
      | { id: number; partner_id: number; region_zone_id: number; name_ko: string }
      | undefined;

    if (!venue) {
      throw notFound('공연장을 찾을 수 없습니다.', 'VENUE_NOT_FOUND');
    }
    assertVenueOwnerOrAdmin(user, venue.partner_id);

    const today = getTodayKst();
    const from = query.from ?? addCalendarDays(today, -29);
    const to = query.to ?? today;
    if (from > to) {
      throw badRequest('조회 종료일(to)은 시작일(from)보다 같거나 늦어야 합니다.', 'INVALID_DATE_RANGE');
    }

    const dates = enumerateDates(from, to);
    const totalSlots = dates.length * 3; // MORNING, AFTERNOON, EVENING

    const slotRows = this.db
      .prepare(
        `SELECT block_source, COUNT(*) AS cnt
         FROM venue_schedule_slots
         WHERE venue_id = ?
           AND slot_date >= ? AND slot_date <= ?
           AND time_slot IN ('MORNING', 'AFTERNOON', 'EVENING')
           AND status = 'OCCUPIED'
         GROUP BY block_source`,
      )
      .all(venue.id, from, to) as Array<{ block_source: string; cnt: number }>;

    let externalRentalSlots = 0;
    let houseEventSlots = 0;
    let maintenanceSlots = 0;
    for (const r of slotRows) {
      if (r.block_source === 'CONFIRMED_BOOKING') {
        externalRentalSlots += r.cnt;
      } else if (r.block_source === 'HOUSE_EVENT') {
        houseEventSlots += r.cnt;
      } else if (r.block_source === 'MAINTENANCE') {
        maintenanceSlots += r.cnt;
      }
    }
    const occupiedSlots = externalRentalSlots + houseEventSlots + maintenanceSlots;

    const totalPct = totalSlots > 0 ? round1((occupiedSlots / totalSlots) * 100) : 0;
    const externalRentalPct = totalSlots > 0 ? round1((externalRentalSlots / totalSlots) * 100) : 0;
    const houseEventPct = totalSlots > 0 ? round1((houseEventSlots / totalSlots) * 100) : 0;

    // Peer views: strictly anonymized regional average across OTHER approved venues in same region_zone_id.
    // When the requested occupancy window [from, to] is in the future, anchor view metrics to recent dates through today KST.
    const viewFrom = from > today ? addCalendarDays(today, -29) : from;
    const viewTo = to < today ? to : today;
    const viewDates = viewFrom <= viewTo ? enumerateDates(viewFrom, viewTo) : [today];

    const myViewRows = this.db
      .prepare(
        `SELECT view_date, view_count
         FROM venue_daily_views
         WHERE venue_id = ? AND view_date >= ? AND view_date <= ?
         ORDER BY view_date ASC`,
      )
      .all(venue.id, viewFrom, viewTo) as Array<{ view_date: string; view_count: number }>;
    const myViewMap = new Map(myViewRows.map((r) => [r.view_date, r.view_count]));

    const peerCountRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM venues
         WHERE region_zone_id = ? AND approval_status = 'APPROVED' AND id != ?`,
      )
      .get(venue.region_zone_id, venue.id) as { cnt: number };
    const peerCount = peerCountRow.cnt;
    const insufficientPeers = peerCount === 0;

    const peerSumRows =
      peerCount > 0
        ? (this.db
            .prepare(
              `SELECT vdv.view_date, SUM(vdv.view_count) AS total_views
               FROM venue_daily_views vdv
               JOIN venues v ON v.id = vdv.venue_id
               WHERE v.region_zone_id = ? AND v.approval_status = 'APPROVED' AND v.id != ?
                 AND vdv.view_date >= ? AND vdv.view_date <= ?
               GROUP BY vdv.view_date
               ORDER BY vdv.view_date ASC`,
            )
            .all(venue.region_zone_id, venue.id, viewFrom, viewTo) as Array<{
            view_date: string;
            total_views: number;
          }>)
        : [];
    const peerSumMap = new Map(peerSumRows.map((r) => [r.view_date, r.total_views]));

    const venueDaily = viewDates.map((d) => ({
      date: d,
      viewCount: myViewMap.get(d) ?? 0,
    }));
    const regionalAvgDaily = viewDates.map((d) => ({
      date: d,
      avgViewCount: peerCount > 0 ? round1((peerSumMap.get(d) ?? 0) / peerCount) : 0,
    }));

    // Revenue & settlements (PAID payments for this venue)
    const payRows = this.db
      .prepare(
        `SELECT p.id, p.booking_id, p.payment_type, p.method, p.amount_krw,
                p.base_fee_krw, p.ancillary_fee_krw, p.vat_krw,
                p.status, p.settlement_status, p.receipt_no, p.paid_at, p.settled_at,
                b.application_no, b.performance_title, u.name AS planner_name, u.organization AS planner_org
         FROM payments p
         JOIN booking_applications b ON b.id = p.booking_id
         JOIN users u ON u.id = b.planner_id
         WHERE b.venue_id = ? AND p.status = 'PAID'
         ORDER BY p.paid_at DESC, p.id DESC`,
      )
      .all(venue.id) as Array<{
      id: number;
      booking_id: number;
      payment_type: string;
      method: string;
      amount_krw: number;
      base_fee_krw: number;
      ancillary_fee_krw: number;
      vat_krw: number;
      status: string;
      settlement_status: string;
      receipt_no: string | null;
      paid_at: string | null;
      settled_at: string | null;
      application_no: string;
      performance_title: string;
      planner_name: string;
      planner_org: string;
    }>;

    let baseFeeKrw = 0;
    let ancillaryFeeKrw = 0;
    let vatKrw = 0;
    let totalKrw = 0;

    for (const p of payRows) {
      const fullSum = p.base_fee_krw + p.ancillary_fee_krw + p.vat_krw;
      if (fullSum > 0 && fullSum !== p.amount_krw) {
        const ratio = p.amount_krw / fullSum;
        const scaledBase = Math.round(p.base_fee_krw * ratio);
        const scaledAnc = Math.round(p.ancillary_fee_krw * ratio);
        const scaledVat = p.amount_krw - scaledBase - scaledAnc;
        baseFeeKrw += scaledBase;
        ancillaryFeeKrw += scaledAnc;
        vatKrw += scaledVat;
      } else {
        baseFeeKrw += p.base_fee_krw;
        ancillaryFeeKrw += p.ancillary_fee_krw;
        vatKrw += p.vat_krw;
      }
      totalKrw += p.amount_krw;
    }

    return {
      venueId: venue.id,
      from,
      to,
      occupancy: {
        totalPct,
        externalRentalPct,
        houseEventPct,
        occupiedSlots,
        externalRentalSlots,
        houseEventSlots,
        totalSlots,
      },
      peerViews: {
        venueDaily,
        regionalAvgDaily,
        peerCount,
        insufficientPeers,
      },
      revenue: {
        baseFeeKrw,
        ancillaryFeeKrw,
        vatKrw,
        totalKrw,
        settlements: payRows.map((p) => ({
          id: p.id,
          bookingId: p.booking_id,
          applicationNo: p.application_no,
          performanceTitle: p.performance_title,
          plannerName: p.planner_name,
          plannerOrg: p.planner_org,
          paymentType: p.payment_type,
          method: p.method,
          amountKrw: p.amount_krw,
          baseFeeKrw: p.base_fee_krw,
          ancillaryFeeKrw: p.ancillary_fee_krw,
          vatKrw: p.vat_krw,
          status: p.status,
          settlementStatus: p.settlement_status,
          receiptNo: p.receipt_no,
          paidAt: p.paid_at,
          settledAt: p.settled_at,
        })),
      },
    };
  }

  getPlannerAnalytics(
    user: AuthenticatedUser,
    filters?: { from?: string; to?: string; region?: string; status?: string },
  ): {
    byRegion: Array<{
      regionCode: string;
      regionNameKo: string;
      bookingCount: number;
      confirmedCount: number;
      totalPaidKrw: number;
    }>;
    activeBookings: Array<Record<string, unknown>>;
    totalPaidKrw: number;
    settlements: Array<Record<string, unknown>>;
  } {
    const where: string[] = ['b.planner_id = ?'];
    const params: unknown[] = [user.id];

    if (filters?.region) {
      where.push('(rz.code = ? OR rz.name_ko = ?)');
      params.push(filters.region, filters.region);
    }
    if (filters?.status) {
      where.push('b.status = ?');
      params.push(filters.status);
    }

    const bookings = this.db
      .prepare(
        `SELECT b.id, b.application_no, b.venue_id, b.performance_title, b.performance_genre,
                b.status, b.base_fee_krw, b.ancillary_fee_krw, b.subtotal_krw, b.vat_krw,
                b.total_fee_krw, b.deposit_fee_krw, b.submitted_at, b.payment_due_at, b.confirmed_at,
                v.name_ko AS venue_name_ko, rz.code AS region_code, rz.name_ko AS region_name_ko,
                (SELECT MIN(r.slot_date) FROM booking_slot_requests r WHERE r.booking_id = b.id) AS first_slot_date,
                (SELECT MIN(r.queue_number) FROM booking_slot_requests r WHERE r.booking_id = b.id) AS queue_number
         FROM booking_applications b
         JOIN venues v ON v.id = b.venue_id
         JOIN region_zones rz ON rz.id = v.region_zone_id
         WHERE ${where.join(' AND ')}
         ORDER BY b.created_at DESC, b.id DESC`,
      )
      .all(...params) as Array<{
      id: number;
      application_no: string;
      venue_id: number;
      performance_title: string;
      performance_genre: string;
      status: string;
      base_fee_krw: number;
      ancillary_fee_krw: number;
      subtotal_krw: number;
      vat_krw: number;
      total_fee_krw: number;
      deposit_fee_krw: number;
      submitted_at: string;
      payment_due_at: string | null;
      confirmed_at: string | null;
      venue_name_ko: string;
      region_code: string;
      region_name_ko: string;
      first_slot_date: string | null;
      queue_number: number | null;
    }>;

    const filteredBookings = bookings.filter((b) => {
      if (filters?.from && b.first_slot_date && b.first_slot_date < filters.from) return false;
      if (filters?.to && b.first_slot_date && b.first_slot_date > filters.to) return false;
      return true;
    });

    const bookingIds = filteredBookings.map((b) => b.id);
    const paidByBooking = new Map<number, number>();
    let settlements: Array<Record<string, unknown>> = [];
    let totalPaidKrw = 0;

    if (bookingIds.length > 0) {
      const ph = bookingIds.map(() => '?').join(', ');
      const payRows = this.db
        .prepare(
          `SELECT p.id, p.booking_id, p.payment_type, p.method, p.amount_krw,
                  p.base_fee_krw, p.ancillary_fee_krw, p.vat_krw, p.status, p.settlement_status,
                  p.receipt_no, p.paid_at,
                  b.application_no, b.performance_title, v.name_ko AS venue_name_ko,
                  rz.code AS region_code, rz.name_ko AS region_name_ko
           FROM payments p
           JOIN booking_applications b ON b.id = p.booking_id
           JOIN venues v ON v.id = b.venue_id
           JOIN region_zones rz ON rz.id = v.region_zone_id
           WHERE p.booking_id IN (${ph}) AND p.status = 'PAID'
           ORDER BY p.paid_at DESC, p.id DESC`,
        )
        .all(...bookingIds) as Array<{
        id: number;
        booking_id: number;
        payment_type: string;
        method: string;
        amount_krw: number;
        base_fee_krw: number;
        ancillary_fee_krw: number;
        vat_krw: number;
        status: string;
        settlement_status: string;
        receipt_no: string | null;
        paid_at: string | null;
        application_no: string;
        performance_title: string;
        venue_name_ko: string;
        region_code: string;
        region_name_ko: string;
      }>;

      for (const p of payRows) {
        totalPaidKrw += p.amount_krw;
        paidByBooking.set(p.booking_id, (paidByBooking.get(p.booking_id) ?? 0) + p.amount_krw);
      }

      settlements = payRows.map((p) => ({
        id: p.id,
        bookingId: p.booking_id,
        applicationNo: p.application_no,
        performanceTitle: p.performance_title,
        venueNameKo: p.venue_name_ko,
        regionCode: p.region_code,
        regionNameKo: p.region_name_ko,
        paymentType: p.payment_type,
        method: p.method,
        amountKrw: p.amount_krw,
        baseFeeKrw: p.base_fee_krw,
        ancillaryFeeKrw: p.ancillary_fee_krw,
        vatKrw: p.vat_krw,
        status: p.status,
        settlementStatus: p.settlement_status,
        receiptNo: p.receipt_no,
        paidAt: p.paid_at,
      }));
    }

    const regionMap = new Map<
      string,
      { regionCode: string; regionNameKo: string; bookingCount: number; confirmedCount: number; totalPaidKrw: number }
    >();

    for (const b of filteredBookings) {
      let entry = regionMap.get(b.region_code);
      if (!entry) {
        entry = {
          regionCode: b.region_code,
          regionNameKo: b.region_name_ko,
          bookingCount: 0,
          confirmedCount: 0,
          totalPaidKrw: 0,
        };
        regionMap.set(b.region_code, entry);
      }
      entry.bookingCount += 1;
      if (b.status === 'CONFIRMED') {
        entry.confirmedCount += 1;
      }
      entry.totalPaidKrw += paidByBooking.get(b.id) ?? 0;
    }

    return {
      byRegion: Array.from(regionMap.values()),
      activeBookings: filteredBookings.map((b) => ({
        id: b.id,
        applicationNo: b.application_no,
        venueId: b.venue_id,
        venueNameKo: b.venue_name_ko,
        regionCode: b.region_code,
        regionNameKo: b.region_name_ko,
        performanceTitle: b.performance_title,
        performanceGenre: b.performance_genre,
        status: b.status,
        queueNumber: b.queue_number ?? 1,
        firstSlotDate: b.first_slot_date,
        baseFeeKrw: b.base_fee_krw,
        ancillaryFeeKrw: b.ancillary_fee_krw,
        vatKrw: b.vat_krw,
        totalFeeKrw: b.total_fee_krw,
        depositFeeKrw: b.deposit_fee_krw,
        paidKrw: paidByBooking.get(b.id) ?? 0,
        submittedAt: b.submitted_at,
        paymentDueAt: b.payment_due_at,
        confirmedAt: b.confirmed_at,
      })),
      totalPaidKrw,
      settlements,
    };
  }

  async exportPlannerAnalyticsXlsx(
    user: AuthenticatedUser,
    filters?: { from?: string; to?: string; region?: string; status?: string },
  ): Promise<Buffer> {
    const analytics = this.getPlannerAnalytics(user, filters);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = '대단위전국매칭';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('대관 정산 내역');
    sheet.columns = [
      { header: '신청번호', key: 'applicationNo', width: 22 },
      { header: '권역', key: 'regionNameKo', width: 12 },
      { header: '공연장명', key: 'venueNameKo', width: 28 },
      { header: '공연명', key: 'performanceTitle', width: 28 },
      { header: '진행상태', key: 'status', width: 16 },
      { header: '기본대관료(원)', key: 'baseFeeKrw', width: 16 },
      { header: '부대설비(원)', key: 'ancillaryFeeKrw', width: 14 },
      { header: '부가세(원)', key: 'vatKrw', width: 14 },
      { header: '총대관료(원)', key: 'totalFeeKrw', width: 16 },
      { header: '결제금액(원)', key: 'paidKrw', width: 16 },
    ];

    for (const b of analytics.activeBookings) {
      sheet.addRow({
        applicationNo: b.applicationNo,
        regionNameKo: b.regionNameKo,
        venueNameKo: b.venueNameKo,
        performanceTitle: b.performanceTitle,
        status: b.status,
        baseFeeKrw: b.baseFeeKrw,
        ancillaryFeeKrw: b.ancillaryFeeKrw,
        vatKrw: b.vatKrw,
        totalFeeKrw: b.totalFeeKrw,
        paidKrw: b.paidKrw,
      });
    }

    const summarySheet = workbook.addWorksheet('권역별 요약');
    summarySheet.columns = [
      { header: '권역코드', key: 'regionCode', width: 16 },
      { header: '권역명', key: 'regionNameKo', width: 16 },
      { header: '전체 신청 건수', key: 'bookingCount', width: 16 },
      { header: '최종 확정 건수', key: 'confirmedCount', width: 16 },
      { header: '결제 합계(원)', key: 'totalPaidKrw', width: 18 },
    ];
    for (const r of analytics.byRegion) {
      summarySheet.addRow(r);
    }

    const arrayBuf = await workbook.xlsx.writeBuffer();
    return Buffer.from(arrayBuf);
  }

  async exportPlannerAnalyticsPdf(
    user: AuthenticatedUser,
    filters?: { from?: string; to?: string; region?: string; status?: string },
  ): Promise<Buffer> {
    const analytics = this.getPlannerAnalytics(user, filters);

    return renderPdfBuffer(this.config, (doc) => {
      doc.fontSize(18).text('공연 기획자 대관 현황 및 정산 리포트', { align: 'center' });
      doc.moveDown(0.5);
      doc.fontSize(10).text(`기획자: ${user.name} (${user.organization || user.email})`);
      doc.text(`발급 일시: ${new Date().toISOString()}`);
      doc.text(`총 결제 정산 금액: ${analytics.totalPaidKrw.toLocaleString('ko-KR')}원`);
      doc.moveDown(1);

      doc.fontSize(13).text('1. 권역별 대관 요약');
      doc.moveDown(0.3);
      doc.fontSize(10);
      if (analytics.byRegion.length === 0) {
        doc.text('조회된 대관 이력이 없습니다.');
      } else {
        for (const r of analytics.byRegion) {
          doc.text(
            `• ${r.regionNameKo} (${r.regionCode}): 전체 ${r.bookingCount}건 / 확정 ${r.confirmedCount}건 / 결제액 ${r.totalPaidKrw.toLocaleString('ko-KR')}원`,
          );
        }
      }

      doc.moveDown(1);
      doc.fontSize(13).text('2. 대관 신청 및 정산 상세 내역');
      doc.moveDown(0.3);
      doc.fontSize(9);
      if (analytics.activeBookings.length === 0) {
        doc.text('표시할 상세 내역이 없습니다.');
      } else {
        for (const b of analytics.activeBookings) {
          doc.text(
            `[${String(b.applicationNo)}] ${String(b.regionNameKo)} | ${String(b.venueNameKo)} | ${String(b.performanceTitle)} | 상태: ${String(b.status)} | 총액: ${Number(b.totalFeeKrw).toLocaleString('ko-KR')}원 | 결제: ${Number(b.paidKrw).toLocaleString('ko-KR')}원`,
          );
        }
      }
    });
  }

  getAdminAnalytics(): Record<string, unknown> {
    const users = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN role = 'PLANNER' THEN 1 ELSE 0 END) AS planners,
           SUM(CASE WHEN role = 'PARTNER' THEN 1 ELSE 0 END) AS partners,
           SUM(CASE WHEN role = 'PARTNER' AND partner_approval_status = 'PENDING' THEN 1 ELSE 0 END) AS pending_partners,
           SUM(CASE WHEN role = 'ADMIN' THEN 1 ELSE 0 END) AS admins
         FROM users`,
      )
      .get() as Record<string, number>;

    const venues = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN approval_status = 'APPROVED' THEN 1 ELSE 0 END) AS approved,
           SUM(CASE WHEN approval_status = 'PENDING' THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN approval_status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected
         FROM venues`,
      )
      .get() as Record<string, number>;

    const bookings = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'CONFIRMED' THEN 1 ELSE 0 END) AS confirmed,
           SUM(CASE WHEN status IN ('SUBMITTED','UNDER_REVIEW','SUPPLEMENT_REQUESTED','CONDITIONALLY_APPROVED','APPROVED','CONTRACT_SIGNED','PAYMENT_PENDING') THEN 1 ELSE 0 END) AS active
         FROM booking_applications`,
      )
      .get() as Record<string, number>;

    const revenueRow = this.db
      .prepare("SELECT COALESCE(SUM(amount_krw), 0) AS total_krw FROM payments WHERE status = 'PAID'")
      .get() as { total_krw: number };

    const csRow = this.db
      .prepare("SELECT COUNT(*) AS open_cnt FROM cs_inquiries WHERE status != 'RESOLVED'")
      .get() as { open_cnt: number };

    const byRegion = this.db
      .prepare(
        `SELECT rz.code AS regionCode, rz.name_ko AS regionNameKo,
                COUNT(DISTINCT CASE WHEN v.approval_status = 'APPROVED' THEN v.id END) AS venueCount,
                COUNT(DISTINCT b.id) AS bookingCount,
                COUNT(DISTINCT CASE WHEN b.status = 'CONFIRMED' THEN b.id END) AS confirmedCount,
                COALESCE(SUM(CASE WHEN p.status = 'PAID' THEN p.amount_krw ELSE 0 END), 0) AS revenueKrw
         FROM region_zones rz
         LEFT JOIN venues v ON v.region_zone_id = rz.id
         LEFT JOIN booking_applications b ON b.venue_id = v.id
         LEFT JOIN payments p ON p.booking_id = b.id AND p.status = 'PAID'
         WHERE rz.is_active = 1
         GROUP BY rz.id
         ORDER BY rz.display_order ASC, rz.id ASC`,
      )
      .all() as Array<Record<string, unknown>>;

    return {
      summary: {
        totalUsers: users.total ?? 0,
        planners: users.planners ?? 0,
        partners: users.partners ?? 0,
        pendingPartners: users.pending_partners ?? 0,
        admins: users.admins ?? 0,
        totalVenues: venues.total ?? 0,
        approvedVenues: venues.approved ?? 0,
        pendingVenues: venues.pending ?? 0,
        totalBookings: bookings.total ?? 0,
        confirmedBookings: bookings.confirmed ?? 0,
        activeBookings: bookings.active ?? 0,
        totalRevenueKrw: revenueRow.total_krw ?? 0,
        openCsTickets: csRow.open_cnt ?? 0,
      },
      byRegion,
    };
  }
}
