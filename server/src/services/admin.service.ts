import type { CsTicketCategory, CsTicketStatus, UserRole } from '@venue/shared';
import type { DbInstance } from '../db/connection.js';
import type { AuthenticatedUser } from '../middleware/auth.js';
import { badRequest, conflict, notFound } from '../middleware/errorHandler.js';
import { FieldCipher } from '../security/crypto.js';
import { NotificationService } from './notification.service.js';
import { VenueService } from './venue.service.js';

export class AdminService {
  constructor(
    private readonly db: DbInstance,
    private readonly cipher: FieldCipher,
    private readonly venueService: VenueService,
    private readonly notificationService: NotificationService,
  ) {}

  // ---- Regions Master CRUD ----

  listRegions(): Array<Record<string, unknown>> {
    const zones = this.db
      .prepare(
        `SELECT rz.*,
                (SELECT COUNT(*) FROM venues v WHERE v.region_zone_id = rz.id) AS venue_count,
                (SELECT COUNT(*) FROM sub_regions sr WHERE sr.zone_id = rz.id) AS sub_region_count
         FROM region_zones rz
         ORDER BY rz.display_order ASC, rz.id ASC`,
      )
      .all() as Array<{
      id: number;
      code: string;
      name_ko: string;
      display_order: number;
      center_lat: number;
      center_lng: number;
      is_active: number;
      venue_count: number;
      sub_region_count: number;
    }>;

    return zones.map((z) => ({
      id: z.id,
      code: z.code,
      nameKo: z.name_ko,
      displayOrder: z.display_order,
      centerLat: z.center_lat,
      centerLng: z.center_lng,
      isActive: z.is_active === 1,
      venueCount: z.venue_count,
      subRegionCount: z.sub_region_count,
    }));
  }

  createRegion(input: {
    code: string;
    nameKo: string;
    displayOrder: number;
    centerLat: number;
    centerLng: number;
    isActive: boolean;
  }): Record<string, unknown> {
    const res = this.db
      .prepare(
        `INSERT INTO region_zones (code, name_ko, display_order, center_lat, center_lng, is_active)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.code,
        input.nameKo,
        input.displayOrder,
        input.centerLat,
        input.centerLng,
        input.isActive ? 1 : 0,
      );

    this.venueService.invalidateAllVenueCaches();
    const id = Number(res.lastInsertRowid);
    const created = this.listRegions().find((r) => r.id === id)!;
    return created;
  }

  updateRegion(
    regionId: number,
    input: Partial<{
      code: string;
      nameKo: string;
      displayOrder: number;
      centerLat: number;
      centerLng: number;
      isActive: boolean;
    }>,
  ): Record<string, unknown> {
    const existing = this.db
      .prepare('SELECT * FROM region_zones WHERE id = ?')
      .get(regionId) as
      | {
          id: number;
          code: string;
          name_ko: string;
          display_order: number;
          center_lat: number;
          center_lng: number;
          is_active: number;
        }
      | undefined;

    if (!existing) {
      throw notFound('권역을 찾을 수 없습니다.', 'REGION_NOT_FOUND');
    }

    this.db
      .prepare(
        `UPDATE region_zones
         SET code = ?, name_ko = ?, display_order = ?, center_lat = ?, center_lng = ?, is_active = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      )
      .run(
        input.code ?? existing.code,
        input.nameKo ?? existing.name_ko,
        input.displayOrder ?? existing.display_order,
        input.centerLat ?? existing.center_lat,
        input.centerLng ?? existing.center_lng,
        input.isActive !== undefined ? (input.isActive ? 1 : 0) : existing.is_active,
        regionId,
      );

    this.venueService.invalidateAllVenueCaches();
    return this.listRegions().find((r) => r.id === regionId)!;
  }

  deleteRegion(regionId: number): { ok: true; deletedId: number } {
    const existing = this.db
      .prepare('SELECT id FROM region_zones WHERE id = ?')
      .get(regionId) as { id: number } | undefined;

    if (!existing) {
      throw notFound('권역을 찾을 수 없습니다.', 'REGION_NOT_FOUND');
    }

    const venueRef = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM venues WHERE region_zone_id = ?')
      .get(regionId) as { cnt: number };

    if (venueRef.cnt > 0) {
      throw conflict(
        `해당 권역에 소속된 공연장이 ${venueRef.cnt}개 존재하여 삭제할 수 없습니다.`,
        'REGION_IN_USE',
      );
    }

    this.db.prepare('DELETE FROM sub_regions WHERE zone_id = ?').run(regionId);
    this.db.prepare('DELETE FROM region_zones WHERE id = ?').run(regionId);
    this.venueService.invalidateAllVenueCaches();
    return { ok: true, deletedId: regionId };
  }

  // ---- Partner Approvals ----

  listPartners(): Array<Record<string, unknown>> {
    const rows = this.db
      .prepare(
        `SELECT id, email, name, role, organization, phone_enc, business_reg_no_enc,
                partner_approval_status, partner_rejection_reason, is_active, created_at
         FROM users
         WHERE role = 'PARTNER'
         ORDER BY CASE partner_approval_status WHEN 'PENDING' THEN 0 ELSE 1 END, created_at DESC`,
      )
      .all() as Array<{
      id: number;
      email: string;
      name: string;
      role: string;
      organization: string;
      phone_enc: string | null;
      business_reg_no_enc: string | null;
      partner_approval_status: string;
      partner_rejection_reason: string | null;
      is_active: number;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      name: r.name,
      role: r.role,
      organization: r.organization,
      phone: this.cipher.decryptNullable(r.phone_enc),
      businessRegNo: this.cipher.decryptNullable(r.business_reg_no_enc),
      partnerApprovalStatus: r.partner_approval_status,
      partnerRejectionReason: r.partner_rejection_reason,
      isActive: r.is_active === 1,
      createdAt: r.created_at,
    }));
  }

  approvePartner(
    partnerId: number,
    input: { status: 'APPROVED' | 'REJECTED'; reason?: string },
  ): Record<string, unknown> {
    const row = this.db
      .prepare("SELECT id, role, name FROM users WHERE id = ? AND role = 'PARTNER'")
      .get(partnerId) as { id: number; role: string; name: string } | undefined;

    if (!row) {
      throw notFound('파트너 계정을 찾을 수 없습니다.', 'PARTNER_NOT_FOUND');
    }

    this.db
      .prepare(
        `UPDATE users
         SET partner_approval_status = ?, partner_rejection_reason = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      )
      .run(input.status, input.status === 'REJECTED' ? (input.reason ?? null) : null, partnerId);

    this.notificationService.notify({
      userId: partnerId,
      eventType: input.status === 'APPROVED' ? 'PARTNER_APPROVED' : 'PARTNER_REJECTED',
      title: input.status === 'APPROVED' ? '[파트너 입점 승인 완료]' : '[파트너 입점 반려 안내]',
      body:
        input.status === 'APPROVED'
          ? '파트너 입점이 승인되었습니다. 이제 공연장을 등록하고 대관을 관리할 수 있습니다.'
          : `파트너 입점이 반려되었습니다. 사유: ${input.reason ?? '관리자 문의'}`,
    });

    return this.listPartners().find((p) => p.id === partnerId)!;
  }

  // ---- Venue Approvals ----

  listAdminVenues(): Array<Record<string, unknown>> {
    const rows = this.db
      .prepare(
        `SELECT v.id, v.partner_id, v.name_ko, v.name_en, v.road_address, v.venue_type,
                v.total_seats, v.seat_tier, v.approval_status, v.approval_reason, v.created_at,
                rz.code AS region_code, rz.name_ko AS region_name_ko,
                sr.sido_name, sr.sigungu_name,
                u.name AS partner_name, u.organization AS partner_org
         FROM venues v
         JOIN region_zones rz ON rz.id = v.region_zone_id
         JOIN sub_regions sr ON sr.id = v.sub_region_id
         JOIN users u ON u.id = v.partner_id
         ORDER BY CASE v.approval_status WHEN 'PENDING' THEN 0 ELSE 1 END, v.created_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: r.id,
      partnerId: r.partner_id,
      partnerName: r.partner_name,
      partnerOrg: r.partner_org,
      regionCode: r.region_code,
      regionNameKo: r.region_name_ko,
      subRegion: `${String(r.sido_name)} ${String(r.sigungu_name)}`,
      nameKo: r.name_ko,
      nameEn: r.name_en,
      roadAddress: r.road_address,
      venueType: r.venue_type,
      totalSeats: r.total_seats,
      seatTier: r.seat_tier,
      approvalStatus: r.approval_status,
      approvalReason: r.approval_reason,
      createdAt: r.created_at,
    }));
  }

  approveVenue(
    venueId: number,
    input: { status: 'APPROVED' | 'REJECTED' | 'SUSPENDED'; reason?: string },
  ): Record<string, unknown> {
    const venue = this.db
      .prepare('SELECT id, partner_id, name_ko FROM venues WHERE id = ?')
      .get(venueId) as { id: number; partner_id: number; name_ko: string } | undefined;

    if (!venue) {
      throw notFound('공연장을 찾을 수 없습니다.', 'VENUE_NOT_FOUND');
    }

    this.db
      .prepare(
        `UPDATE venues
         SET approval_status = ?, approval_reason = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      )
      .run(input.status, input.reason ?? null, venueId);

    this.venueService.invalidateAllVenueCaches();

    this.notificationService.notify({
      userId: venue.partner_id,
      eventType: 'VENUE_APPROVAL_UPDATED',
      title: `[공연장 심사 결과] ${venue.name_ko}`,
      body: `'${venue.name_ko}' 공연장이 ${input.status} 상태로 변경되었습니다.${input.reason ? ` (${input.reason})` : ''}`,
    });

    return this.listAdminVenues().find((v) => v.id === venueId)!;
  }

  // ---- Users & RBAC ----

  listUsers(): Array<Record<string, unknown>> {
    const rows = this.db
      .prepare(
        `SELECT id, email, name, role, organization, partner_approval_status, is_active, created_at
         FROM users
         ORDER BY id ASC`,
      )
      .all() as Array<{
      id: number;
      email: string;
      name: string;
      role: UserRole;
      organization: string;
      partner_approval_status: string;
      is_active: number;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      name: r.name,
      role: r.role,
      organization: r.organization,
      partnerApprovalStatus: r.partner_approval_status,
      isActive: r.is_active === 1,
      createdAt: r.created_at,
    }));
  }

  updateUserRole(targetUserId: number, newRole: UserRole): Record<string, unknown> {
    const target = this.db
      .prepare('SELECT id, role, partner_approval_status, is_active FROM users WHERE id = ?')
      .get(targetUserId) as
      | { id: number; role: UserRole; partner_approval_status: string; is_active: number }
      | undefined;

    if (!target) {
      throw notFound('사용자를 찾을 수 없습니다.', 'USER_NOT_FOUND');
    }

    if (target.role === 'ADMIN' && newRole !== 'ADMIN') {
      const adminCount = (
        this.db
          .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'ADMIN' AND is_active = 1")
          .get() as { cnt: number }
      ).cnt;

      if (adminCount <= 1) {
        throw badRequest(
          '최소 1명의 활성 관리자 계정이 유지되어야 합니다. 마지막 관리자의 권한은 변경할 수 없습니다.',
          'LAST_ADMIN_PROTECTED',
        );
      }
    }

    const nextPartnerStatus =
      newRole === 'PARTNER'
        ? target.partner_approval_status === 'NONE'
          ? 'APPROVED'
          : target.partner_approval_status
        : 'NONE';

    this.db
      .prepare(
        `UPDATE users
         SET role = ?, partner_approval_status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      )
      .run(newRole, nextPartnerStatus, targetUserId);

    return this.listUsers().find((u) => u.id === targetUserId)!;
  }

  // ---- CS Tickets ----

  listCsTickets(user: AuthenticatedUser): Array<Record<string, unknown>> {
    const sql =
      user.role === 'ADMIN'
        ? `SELECT c.*, u.name AS user_name, u.email AS user_email, u.role AS user_role
           FROM cs_inquiries c
           JOIN users u ON u.id = c.user_id
           ORDER BY CASE c.status WHEN 'OPEN' THEN 0 WHEN 'IN_PROGRESS' THEN 1 ELSE 2 END, c.created_at DESC`
        : `SELECT c.*, u.name AS user_name, u.email AS user_email, u.role AS user_role
           FROM cs_inquiries c
           JOIN users u ON u.id = c.user_id
           WHERE c.user_id = ?
           ORDER BY c.created_at DESC`;

    const rows = (
      user.role === 'ADMIN' ? this.db.prepare(sql).all() : this.db.prepare(sql).all(user.id)
    ) as Array<{
      id: number;
      user_id: number;
      booking_id: number | null;
      category: string;
      subject: string;
      body: string;
      status: string;
      admin_reply: string | null;
      resolved_by: number | null;
      created_at: string;
      updated_at: string;
      resolved_at: string | null;
      user_name: string;
      user_email: string;
      user_role: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      userName: r.user_name,
      userEmail: r.user_email,
      userRole: r.user_role,
      bookingId: r.booking_id,
      category: r.category,
      subject: r.subject,
      body: r.body,
      content: r.body,
      status: r.status,
      adminReply: r.admin_reply,
      resolvedBy: r.resolved_by,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      resolvedAt: r.resolved_at,
    }));
  }

  createCsTicket(
    user: AuthenticatedUser,
    input: {
      bookingId?: number | null;
      category: CsTicketCategory;
      subject: string;
      body: string;
    },
  ): Record<string, unknown> {
    const res = this.db
      .prepare(
        `INSERT INTO cs_inquiries (user_id, booking_id, category, subject, body, status)
         VALUES (?, ?, ?, ?, ?, 'OPEN')`,
      )
      .run(user.id, input.bookingId ?? null, input.category, input.subject, input.body);

    const id = Number(res.lastInsertRowid);
    return this.listCsTickets(user).find((t) => t.id === id)!;
  }

  updateCsTicket(
    ticketId: number,
    adminUser: AuthenticatedUser,
    input: { status: CsTicketStatus; adminReply?: string },
  ): Record<string, unknown> {
    const existing = this.db
      .prepare('SELECT id, user_id, subject FROM cs_inquiries WHERE id = ?')
      .get(ticketId) as { id: number; user_id: number; subject: string } | undefined;

    if (!existing) {
      throw notFound('CS 문의를 찾을 수 없습니다.', 'CS_TICKET_NOT_FOUND');
    }

    const nowIso = new Date().toISOString();
    const resolvedAt = input.status === 'RESOLVED' ? nowIso : null;
    const resolvedBy = input.status === 'RESOLVED' ? adminUser.id : null;

    this.db
      .prepare(
        `UPDATE cs_inquiries
         SET status = ?,
             admin_reply = COALESCE(?, admin_reply),
             resolved_by = COALESCE(?, resolved_by),
             resolved_at = COALESCE(?, resolved_at),
             updated_at = ?
         WHERE id = ?`,
      )
      .run(input.status, input.adminReply ?? null, resolvedBy, resolvedAt, nowIso, ticketId);

    this.notificationService.notify({
      userId: existing.user_id,
      eventType: 'CS_TICKET_UPDATED',
      title: `[고객지원 답변] ${existing.subject}`,
      body: input.adminReply ?? `문의 상태가 '${input.status}'(으)로 업데이트되었습니다.`,
    });

    return this.listCsTickets(adminUser).find((t) => t.id === ticketId)!;
  }
}
