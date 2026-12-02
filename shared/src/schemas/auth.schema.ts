import { z } from 'zod';

/**
 * Public self-registration schema.
 * SECURITY INVARIANT: 'ADMIN' MUST NEVER be allowed here.
 */
export const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email('유효한 이메일 주소를 입력해주세요.').max(255),
  password: z
    .string()
    .min(8, '비밀번호는 8자 이상이어야 합니다.')
    .max(128, '비밀번호는 128자 이하여야 합니다.')
    .refine(
      (v) => /[A-Za-z]/.test(v) && /[0-9]/.test(v),
      '비밀번호는 영문과 숫자를 각각 1자 이상 포함해야 합니다.',
    ),
  name: z.string().trim().min(1, '이름을 입력해주세요.').max(100),
  role: z.enum(['PLANNER', 'PARTNER'], {
    errorMap: () => ({ message: '회원 유형은 PLANNER 또는 PARTNER만 선택할 수 있습니다.' }),
  }),
  organization: z.string().trim().max(150).optional().nullable(),
  phone: z
    .string()
    .trim()
    .regex(/^[0-9+\-\s]{9,20}$/, '올바른 전화번호 형식이 아닙니다.')
    .optional()
    .nullable(),
  businessRegNo: z
    .string()
    .trim()
    .regex(
      /^\d{3}-?\d{2}-?\d{5}$/,
      '사업자등록번호는 10자리 숫자(예: 123-45-67890)여야 합니다.',
    )
    .optional()
    .nullable(),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('유효한 이메일 주소를 입력해주세요.'),
  password: z.string().min(1, '비밀번호를 입력해주세요.'),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
