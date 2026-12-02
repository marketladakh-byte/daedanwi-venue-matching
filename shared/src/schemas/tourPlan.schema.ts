import { z } from 'zod';
import { TIME_SLOTS } from '../types/schedule.js';
import { dateStrSchema } from './primitives.js';

export const createTourPlanSchema = z.object({
  title: z.string().trim().min(1, '투어 플랜 제목을 입력해주세요.').max(200),
  description: z.string().trim().max(1000).optional().nullable(),
});

export const updateTourPlanSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(1000).optional().nullable(),
  })
  .refine(
    (data) => data.title !== undefined || data.description !== undefined,
    '수정할 항목(title 또는 description)을 최소 1개 이상 입력해주세요.',
  );

export const addTourPlanStopSchema = z.object({
  venueId: z.number().int().positive(),
  slotDate: dateStrSchema,
  timeSlot: z.enum(TIME_SLOTS),
  notes: z.string().trim().max(500).optional().nullable(),
});

export type CreateTourPlanInput = z.infer<typeof createTourPlanSchema>;
export type UpdateTourPlanInput = z.infer<typeof updateTourPlanSchema>;
export type AddTourPlanStopInput = z.infer<typeof addTourPlanStopSchema>;
