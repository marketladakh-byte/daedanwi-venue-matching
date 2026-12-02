import { describe, expect, it } from 'vitest';
import {
  ACTIVE_BOOKING_STATUSES,
  EXPIRABLE_BOOKING_STATUSES,
  TERMINAL_BOOKING_STATUSES,
  evaluateTransition,
  getAllowedActions,
  isActiveBookingStatus,
  isExpirableBookingStatus,
  isTerminalBookingStatus,
  type BookingStatus,
} from '../index.js';

describe('bookingMachine — unified 11-state booking workflow', () => {
  it('partitions statuses cleanly into active, expirable, and terminal sets', () => {
    expect(ACTIVE_BOOKING_STATUSES).toHaveLength(7);
    expect(EXPIRABLE_BOOKING_STATUSES).toHaveLength(3);
    expect(TERMINAL_BOOKING_STATUSES).toHaveLength(4);

    for (const s of ACTIVE_BOOKING_STATUSES) {
      expect(isActiveBookingStatus(s)).toBe(true);
      expect(isTerminalBookingStatus(s)).toBe(false);
    }
    for (const s of TERMINAL_BOOKING_STATUSES) {
      expect(isTerminalBookingStatus(s)).toBe(true);
      expect(isActiveBookingStatus(s)).toBe(false);
      expect(isExpirableBookingStatus(s)).toBe(false);
    }
    for (const s of EXPIRABLE_BOOKING_STATUSES) {
      expect(isExpirableBookingStatus(s)).toBe(true);
      expect(isActiveBookingStatus(s)).toBe(true);
    }
  });

  it('supports direct happy path: SUBMITTED -> UNDER_REVIEW -> APPROVED -> CONTRACT_SIGNED -> PAYMENT_PENDING -> CONFIRMED', () => {
    expect(
      evaluateTransition({ from: 'SUBMITTED', action: 'START_REVIEW', actorRole: 'PARTNER' }),
    ).toEqual({ ok: true, nextStatus: 'UNDER_REVIEW' });

    expect(
      evaluateTransition({ from: 'UNDER_REVIEW', action: 'APPROVE', actorRole: 'PARTNER' }),
    ).toEqual({ ok: true, nextStatus: 'APPROVED' });

    expect(
      evaluateTransition({ from: 'APPROVED', action: 'SIGN_CONTRACT', actorRole: 'PLANNER' }),
    ).toEqual({ ok: true, nextStatus: 'CONTRACT_SIGNED' });

    expect(
      evaluateTransition({
        from: 'CONTRACT_SIGNED',
        action: 'INITIATE_PAYMENT',
        actorRole: 'PLANNER',
      }),
    ).toEqual({ ok: true, nextStatus: 'PAYMENT_PENDING' });

    expect(
      evaluateTransition({
        from: 'PAYMENT_PENDING',
        action: 'CONFIRM_PAYMENT',
        actorRole: 'PLANNER',
      }),
    ).toEqual({ ok: true, nextStatus: 'CONFIRMED' });

    // Instant payment directly from CONTRACT_SIGNED -> CONFIRMED
    expect(
      evaluateTransition({
        from: 'CONTRACT_SIGNED',
        action: 'CONFIRM_PAYMENT',
        actorRole: 'PLANNER',
      }),
    ).toEqual({ ok: true, nextStatus: 'CONFIRMED' });
  });

  it('supports multi-round supplement loop and conditional approval via planner accept or partner promote', () => {
    expect(
      evaluateTransition({
        from: 'UNDER_REVIEW',
        action: 'REQUEST_SUPPLEMENT',
        actorRole: 'PARTNER',
        reason: '안전관리계획서 소방 비상구 도면 누락',
      }),
    ).toEqual({ ok: true, nextStatus: 'SUPPLEMENT_REQUESTED' });

    expect(
      evaluateTransition({
        from: 'SUPPLEMENT_REQUESTED',
        action: 'RESUBMIT_SUPPLEMENT',
        actorRole: 'PLANNER',
      }),
    ).toEqual({ ok: true, nextStatus: 'UNDER_REVIEW' });

    expect(
      evaluateTransition({
        from: 'UNDER_REVIEW',
        action: 'CONDITIONAL_APPROVE',
        actorRole: 'PARTNER',
        conditions: '공연 7일 전까지 무대 방염 필증 추가 제출 조건',
      }),
    ).toEqual({ ok: true, nextStatus: 'CONDITIONALLY_APPROVED' });

    expect(
      evaluateTransition({
        from: 'CONDITIONALLY_APPROVED',
        action: 'ACCEPT_CONDITIONS',
        actorRole: 'PLANNER',
      }),
    ).toEqual({ ok: true, nextStatus: 'APPROVED' });

    expect(
      evaluateTransition({
        from: 'CONDITIONALLY_APPROVED',
        action: 'APPROVE',
        actorRole: 'PARTNER',
      }),
    ).toEqual({ ok: true, nextStatus: 'APPROVED' });
  });

  it('allows planner cancellation from all 7 active states and system auto-cancel from all 3 expirable states', () => {
    for (const activeStatus of ACTIVE_BOOKING_STATUSES) {
      expect(
        evaluateTransition({ from: activeStatus, action: 'CANCEL', actorRole: 'PLANNER' }),
      ).toEqual({ ok: true, nextStatus: 'CANCELLED' });

      // SYSTEM can auto-reject any active competing booking when another booking confirms
      expect(
        evaluateTransition({
          from: activeStatus,
          action: 'REJECT',
          actorRole: 'SYSTEM',
          reason: '선순위 대관 최종 확정으로 인한 자동 반려',
        }),
      ).toEqual({ ok: true, nextStatus: 'REJECTED' });
    }

    for (const expirable of EXPIRABLE_BOOKING_STATUSES) {
      expect(
        evaluateTransition({ from: expirable, action: 'AUTO_CANCEL', actorRole: 'SYSTEM' }),
      ).toEqual({ ok: true, nextStatus: 'AUTO_CANCELLED' });
    }
  });

  it('rejects invalid state transitions and transitions out of terminal states with 409', () => {
    const skipReview = evaluateTransition({
      from: 'SUBMITTED',
      action: 'APPROVE',
      actorRole: 'PARTNER',
    });
    expect(skipReview.ok).toBe(false);
    if (!skipReview.ok) {
      expect(skipReview.httpStatus).toBe(409);
      expect(skipReview.errorCode).toBe('INVALID_TRANSITION');
    }

    const skipContract = evaluateTransition({
      from: 'APPROVED',
      action: 'CONFIRM_PAYMENT',
      actorRole: 'PLANNER',
    });
    expect(skipContract.ok).toBe(false);
    if (!skipContract.ok) {
      expect(skipContract.httpStatus).toBe(409);
      expect(skipContract.errorCode).toBe('INVALID_TRANSITION');
    }

    for (const terminal of TERMINAL_BOOKING_STATUSES) {
      const res = evaluateTransition({
        from: terminal,
        action: 'CANCEL',
        actorRole: 'ADMIN',
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.httpStatus).toBe(409);
        expect(res.errorCode).toBe('TERMINAL_STATE');
      }
      expect(getAllowedActions(terminal, 'ADMIN')).toEqual([]);
    }
  });

  it('enforces RBAC actor checks FIRST with 403 FORBIDDEN_ACTOR', () => {
    const plannerApprove = evaluateTransition({
      from: 'CONFIRMED',
      action: 'APPROVE',
      actorRole: 'PLANNER',
    });
    expect(plannerApprove.ok).toBe(false);
    if (!plannerApprove.ok) {
      // Must return 403 even on terminal state so unauthorized actors cannot probe state
      expect(plannerApprove.httpStatus).toBe(403);
      expect(plannerApprove.errorCode).toBe('FORBIDDEN_ACTOR');
    }

    const checks: Array<{ from: BookingStatus; action: Parameters<typeof evaluateTransition>[0]['action']; actorRole: Parameters<typeof evaluateTransition>[0]['actorRole'] }> = [
      { from: 'SUBMITTED', action: 'START_REVIEW', actorRole: 'PLANNER' },
      { from: 'UNDER_REVIEW', action: 'REJECT', actorRole: 'PLANNER' },
      { from: 'APPROVED', action: 'AUTO_CANCEL', actorRole: 'PLANNER' },
      { from: 'APPROVED', action: 'SIGN_CONTRACT', actorRole: 'PARTNER' },
      { from: 'SUPPLEMENT_REQUESTED', action: 'RESUBMIT_SUPPLEMENT', actorRole: 'PARTNER' },
      { from: 'CONDITIONALLY_APPROVED', action: 'ACCEPT_CONDITIONS', actorRole: 'PARTNER' },
    ];

    for (const c of checks) {
      const res = evaluateTransition({ ...c, reason: '사유' });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.httpStatus).toBe(403);
        expect(res.errorCode).toBe('FORBIDDEN_ACTOR');
      }
    }
  });

  it('requires non-empty reason or conditions with 422', () => {
    for (const emptyReason of [undefined, null, '', '   \t\n ']) {
      const sup = evaluateTransition({
        from: 'UNDER_REVIEW',
        action: 'REQUEST_SUPPLEMENT',
        actorRole: 'PARTNER',
        reason: emptyReason,
      });
      expect(sup.ok).toBe(false);
      if (!sup.ok) {
        expect(sup.httpStatus).toBe(422);
        expect(sup.errorCode).toBe('REASON_REQUIRED');
      }

      const rej = evaluateTransition({
        from: 'UNDER_REVIEW',
        action: 'REJECT',
        actorRole: 'PARTNER',
        reason: emptyReason,
      });
      expect(rej.ok).toBe(false);
      if (!rej.ok) {
        expect(rej.httpStatus).toBe(422);
        expect(rej.errorCode).toBe('REASON_REQUIRED');
      }

      const cond = evaluateTransition({
        from: 'UNDER_REVIEW',
        action: 'CONDITIONAL_APPROVE',
        actorRole: 'PARTNER',
        conditions: emptyReason,
      });
      expect(cond.ok).toBe(false);
      if (!cond.ok) {
        expect(cond.httpStatus).toBe(422);
        expect(cond.errorCode).toBe('CONDITIONS_REQUIRED');
      }
    }
  });

  it('computes accurate getAllowedActions for UI gating', () => {
    expect(getAllowedActions('UNDER_REVIEW', 'PARTNER').sort()).toEqual([
      'APPROVE',
      'CONDITIONAL_APPROVE',
      'REJECT',
      'REQUEST_SUPPLEMENT',
    ]);
    expect(getAllowedActions('APPROVED', 'PLANNER').sort()).toEqual([
      'CANCEL',
      'SIGN_CONTRACT',
    ]);
    expect(getAllowedActions('CONDITIONALLY_APPROVED', 'PLANNER').sort()).toEqual([
      'ACCEPT_CONDITIONS',
      'CANCEL',
    ]);
  });
});
