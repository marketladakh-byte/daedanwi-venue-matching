import { z } from 'zod';
import { CS_TICKET_CATEGORIES, CS_TICKET_STATUSES } from '../types/admin.js';
import { USER_ROLES } from '../types/user.js';
import { koreaLatSchema, koreaLngSchema } from './primitives.js';

export const createRegionSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[A-Z][A-Z0-9_]{1,39}$/, '권역 코드는 영문 대문자/숫자/밑줄 조합(2~40자)이어야 합니다.'),
  nameKo: z.string().trim().min(1, '권역 국문명을 입력해주세요.').max(50),
  displayOrder: z.number().int().min(0).default(0),
  centerLat: koreaLatSchema,
  centerLng: koreaLngSchema,
  isActive: z.boolean().default(true),
});

export const updateRegionSchema = createRegionSchema.partial().refine(
  (data) => Object.keys(data).length > 0,
  '수정할 권역 정보를 최소 1개 이상 입력해주세요.',
);

export const partnerApprovalSchema = z.object({
  status: z.enum(['APPROVED', 'REJECTED']),
  reason: z.string().trim().max(1000).optional(),
});

export const venueApprovalSchema = z.object({
  status: z.enum(['APPROVED', 'REJECTED', 'SUSPENDED']),
  reason: z.string().trim().max(1000).optional(),
});

export const updateUserRoleSchema = z.object({
  role: z.enum(USER_ROLES),
});

export const createCsTicketSchema = z.object({
  bookingId: z.number().int().positive().optional().nullable(),
  category: z.enum(CS_TICKET_CATEGORIES).default('GENERAL'),
  subject: z.string().trim().min(1, '문의 제목을 입력해주세요.').max(200),
  body: z.string().trim().min(1, '문의 내용을 입력해주세요.').max(4000),
});

export const updateCsTicketSchema = z.object({
  status: z.enum(CS_TICKET_STATUSES),
  adminReply: z.string().trim().max(4000).optional(),
});

export type CreateRegionInput = z.infer<typeof createRegionSchema>;
export type UpdateRegionInput = z.infer<typeof updateRegionSchema>;
export type PartnerApprovalInput = z.infer<typeof partnerApprovalSchema>;
export type VenueApprovalInput = z.infer<typeof venueApprovalSchema>;
export type UpdateUserRoleInput = z.infer<typeof updateUserRoleSchema>;
export type CreateCsTicketInput = z.infer<typeof createCsTicketSchema>;
export type UpdateCsTicketInput = z.infer<typeof updateCsTicketSchema>;
