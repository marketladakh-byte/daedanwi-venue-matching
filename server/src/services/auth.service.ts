import jwt, { type SignOptions } from 'jsonwebtoken';
import {
  loginSchema,
  registerSchema,
  type AuthResponse,
  type PartnerApprovalStatus,
  type UserDTO,
  type UserRole,
} from '@venue/shared';
import type { AppConfig } from '../config/env.js';
import type { DbInstance } from '../db/connection.js';
import { conflict, notFound, unauthorized } from '../middleware/errorHandler.js';
import type { FieldCipher } from '../security/crypto.js';
import { hashPassword, verifyPassword } from '../security/password.js';

interface UserRow {
  id: number;
  email: string;
  password_hash: string;
  name: string;
  role: UserRole;
  organization: string;
  phone_enc: string | null;
  business_reg_no_enc: string | null;
  partner_approval_status: PartnerApprovalStatus;
  partner_rejection_reason: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export class AuthService {
  private readonly db: DbInstance;
  private readonly config: AppConfig;
  private readonly cipher: FieldCipher;

  constructor(db: DbInstance, config: AppConfig, cipher: FieldCipher) {
    this.db = db;
    this.config = config;
    this.cipher = cipher;
  }

  toSafeUserDTO(row: UserRow): UserDTO {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      organization: row.organization ? row.organization : null,
      phone: this.cipher.decryptNullable(row.phone_enc),
      businessRegNo: this.cipher.decryptNullable(row.business_reg_no_enc),
      partnerApprovalStatus: row.partner_approval_status,
      isActive: row.is_active === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  signToken(user: Pick<UserDTO, 'id' | 'email' | 'role'>): string {
    const signOptions: SignOptions = {
      algorithm: 'HS256',
      expiresIn: this.config.JWT_EXPIRES_IN as SignOptions['expiresIn'],
    };
    return jwt.sign(
      {
        sub: user.id,
        email: user.email,
        role: user.role,
      },
      this.config.JWT_SECRET,
      signOptions,
    );
  }

  async register(payload: unknown): Promise<AuthResponse> {
    const input = registerSchema.parse(payload);
    const normalizedEmail = input.email.toLowerCase();

    const existing = this.db
      .prepare<[string], { id: number }>('SELECT id FROM users WHERE email = ?')
      .get(normalizedEmail);
    if (existing) {
      throw conflict('이미 가입된 이메일 주소입니다.', 'EMAIL_ALREADY_EXISTS');
    }

    const passwordHash = await hashPassword(input.password);
    const phoneEnc = this.cipher.encryptNullable(input.phone ?? null);
    const businessRegNoEnc = this.cipher.encryptNullable(input.businessRegNo ?? null);
    const partnerApprovalStatus: PartnerApprovalStatus =
      input.role === 'PARTNER' ? 'PENDING' : 'NONE';

    const insertResult = this.db
      .prepare(
        `INSERT INTO users (
          email, password_hash, name, role, organization,
          phone_enc, business_reg_no_enc, partner_approval_status, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .run(
        normalizedEmail,
        passwordHash,
        input.name,
        input.role,
        input.organization ?? '',
        phoneEnc,
        businessRegNoEnc,
        partnerApprovalStatus,
      );

    const createdRow = this.db
      .prepare<[number | bigint], UserRow>('SELECT * FROM users WHERE id = ?')
      .get(insertResult.lastInsertRowid);

    if (!createdRow) {
      throw new Error('Failed to retrieve newly registered user');
    }

    const user = this.toSafeUserDTO(createdRow);
    const token = this.signToken(user);
    return { user, token };
  }

  async login(payload: unknown): Promise<AuthResponse> {
    const input = loginSchema.parse(payload);
    const normalizedEmail = input.email.toLowerCase();

    const row = this.db
      .prepare<[string], UserRow>('SELECT * FROM users WHERE email = ?')
      .get(normalizedEmail);

    if (!row) {
      throw unauthorized('이메일 또는 비밀번호가 올바르지 않습니다.', 'INVALID_CREDENTIALS');
    }

    const valid = await verifyPassword(input.password, row.password_hash);
    if (!valid) {
      throw unauthorized('이메일 또는 비밀번호가 올바르지 않습니다.', 'INVALID_CREDENTIALS');
    }

    if (row.is_active !== 1) {
      throw unauthorized('비활성화된 계정입니다. 관리자에게 문의하세요.', 'ACCOUNT_INACTIVE');
    }

    const user = this.toSafeUserDTO(row);
    const token = this.signToken(user);
    return { user, token };
  }

  getProfile(userId: number): UserDTO {
    const row = this.db
      .prepare<[number], UserRow>('SELECT * FROM users WHERE id = ?')
      .get(userId);
    if (!row) {
      throw notFound('사용자를 찾을 수 없습니다.', 'USER_NOT_FOUND');
    }
    if (row.is_active !== 1) {
      throw unauthorized('비활성화된 계정입니다.', 'ACCOUNT_INACTIVE');
    }
    return this.toSafeUserDTO(row);
  }
}
