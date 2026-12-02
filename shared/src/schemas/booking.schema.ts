import { z } from 'zod';
import {
  BOOKING_ACTIONS,
  PAYMENT_METHODS,
  PAYMENT_TYPES,
} from '../types/booking.js';
import { SCHEDULE_PHASES, TIME_SLOTS } from '../types/schedule.js';
import { slotsOverlap } from '../workflow/slotMath.js';
import { dateStrSchema, isoDatetimeSchema } from './primitives.js';

export const bookingSlotInputSchema = z.object({
  slotDate: dateStrSchema,
  timeSlot: z.enum(TIME_SLOTS),
});

export const bookingScheduleSegmentInputSchema = z
  .object({
    phase: z.enum(SCHEDULE_PHASES),
    startDatetime: isoDatetimeSchema,
    endDatetime: isoDatetimeSchema,
    notes: z.string().trim().max(500).optional().nullable(),
  })
  .refine(
    (seg) => Date.parse(seg.startDatetime) < Date.parse(seg.endDatetime),
    {
      path: ['endDatetime'],
      message: '종료 일시(endDatetime)는 시작 일시(startDatetime)보다 늦어야 합니다.',
    },
  );

export const bookingAncillaryItemInputSchema = z.object({
  feeId: z.number().int().positive(),
  quantity: z.number().positive(),
});

export const createBookingSchema = z
  .object({
    venueId: z.number().int().positive(),
    tourPlanId: z.number().int().positive().optional().nullable(),
    performanceTitle: z.string().trim().min(1, '공연명을 입력해주세요.').max(200),
    performanceGenre: z.string().trim().min(1, '공연 장르를 입력해주세요.').max(100),
    hostOrg: z.string().trim().min(1, '주최 기관을 입력해주세요.').max(150),
    organizerOrg: z.string().trim().min(1, '주관 기관을 입력해주세요.').max(150),
    organizerContact: z.string().trim().min(5, '담당자 연락처를 입력해주세요.').max(100),
    expectedAudienceCount: z.number().int().positive('예상 관객 수는 1명 이상이어야 합니다.'),
    notes: z.string().trim().max(2000).optional().default(''),
    slots: z.array(bookingSlotInputSchema).min(1, '최소 1개 이상의 대관 슬롯을 선택해주세요.'),
    scheduleSegments: z
      .array(bookingScheduleSegmentInputSchema)
      .min(1, '최소 1개 이상의 세부 사용 일정(셋업/리허설/본공연/철수)을 입력해주세요.'),
    ancillaryItems: z.array(bookingAncillaryItemInputSchema).optional().default([]),
  })
  .superRefine((data, ctx) => {
    for (let i = 0; i < data.slots.length; i += 1) {
      for (let j = i + 1; j < data.slots.length; j += 1) {
        if (
          data.slots[i].slotDate === data.slots[j].slotDate &&
          slotsOverlap(data.slots[i].timeSlot, data.slots[j].timeSlot)
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['slots', j],
            message: `동일 날짜(${data.slots[j].slotDate})에 중복되는 시간대(${data.slots[i].timeSlot} / ${data.slots[j].timeSlot})를 선택할 수 없습니다.`,
          });
        }
      }
    }
  });

export const bookingTransitionSchema = z
  .object({
    action: z.enum(BOOKING_ACTIONS),
    reason: z.string().trim().max(2000).optional(),
    conditions: z.string().trim().max(2000).optional(),
    paymentDeadlineBusinessDays: z.number().int().min(1).max(30).optional(),
  })
  .superRefine((data, ctx) => {
    if (
      (data.action === 'REQUEST_SUPPLEMENT' || data.action === 'REJECT') &&
      (!data.reason || data.reason.trim().length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reason'],
        message: '보완 요청 또는 반려 시 사유를 반드시 입력해야 합니다.',
      });
    }
    if (
      data.action === 'CONDITIONAL_APPROVE' &&
      (!data.conditions || data.conditions.trim().length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['conditions'],
        message: '조건부 승인 시 승인 조건을 반드시 입력해야 합니다.',
      });
    }
  });

export const UPLOADABLE_DOCUMENT_TYPES = [
  'PERFORMANCE_PROPOSAL',
  'CAST_STAFF_ROSTER',
  'SAFETY_PLAN',
  'BUSINESS_REG_CERT',
  'SUPPLEMENT',
  'CONDITIONAL_DOC',
] as const;

export const bookingDocumentMetaSchema = z.object({
  docType: z.enum(UPLOADABLE_DOCUMENT_TYPES),
  supplementNote: z.string().trim().max(1000).optional(),
});

export const contractSignSchema = z.object({
  signerName: z.string().trim().min(1, '서명자 성명을 입력해주세요.').max(100),
  signatureData: z.string().min(1, '전자서명 데이터가 필요합니다.').max(100000),
  agreedToTerms: z.literal(true).optional().default(true),
});

export const createPaymentSchema = z.object({
  method: z.enum(PAYMENT_METHODS),
  paymentType: z.enum(PAYMENT_TYPES),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

export type CreateBookingInput = z.infer<typeof createBookingSchema>;
export type BookingTransitionInput = z.infer<typeof bookingTransitionSchema>;
export type BookingDocumentMetaInput = z.infer<typeof bookingDocumentMetaSchema>;
export type ContractSignInput = z.infer<typeof contractSignSchema>;
export type CreatePaymentInput = z.infer<typeof createPaymentSchema>;
