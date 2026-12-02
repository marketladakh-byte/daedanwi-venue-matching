import crypto from 'node:crypto';
import type { PaymentMethod, PaymentType } from '@venue/shared';

export interface PgCheckoutRequest {
  bookingId: number;
  applicationNo: string;
  method: PaymentMethod;
  paymentType: PaymentType;
  amountKrw: number;
  idempotencyKey: string;
}

export interface PgCheckoutResult {
  pgProvider: string;
  pgTransactionId: string;
  receiptNo: string;
  status: 'PAID';
  virtualAccountInfo: string | null;
  paidAtIso: string;
}

export interface PgRefundResult {
  pgTransactionId: string;
  refundId: string;
  refundedAtIso: string;
  reason: string;
}

export interface PaymentGatewayAdapter {
  processPayment(req: PgCheckoutRequest): PgCheckoutResult;
  refundPayment(pgTransactionId: string, reason: string): PgRefundResult;
}

export class SandboxPaymentGatewayAdapter implements PaymentGatewayAdapter {
  processPayment(req: PgCheckoutRequest): PgCheckoutResult {
    const token = crypto.randomBytes(6).toString('hex').toUpperCase();
    const pgTransactionId = `PG-${req.method}-${req.bookingId}-${token}`;
    const receiptNo = `RCPT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${token}`;

    const virtualAccountInfo =
      req.method === 'VIRTUAL_ACCOUNT'
        ? JSON.stringify({
            bankName: '국민은행',
            accountNumber: `9401-${Math.floor(1000 + Math.random() * 9000)}-${Math.floor(100000 + Math.random() * 900000)}`,
            depositorName: `대단위전국매칭(${req.applicationNo})`,
          })
        : req.method === 'BANK_TRANSFER'
          ? JSON.stringify({
              bankName: '신한은행',
              accountNumber: '110-402-998811',
              depositorName: '대단위전국매칭 에스크로',
            })
          : null;

    return {
      pgProvider: 'PG_SANDBOX',
      pgTransactionId,
      receiptNo,
      status: 'PAID',
      virtualAccountInfo,
      paidAtIso: new Date().toISOString(),
    };
  }

  refundPayment(pgTransactionId: string, reason: string): PgRefundResult {
    return {
      pgTransactionId,
      refundId: `RFND-${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
      refundedAtIso: new Date().toISOString(),
      reason,
    };
  }
}
