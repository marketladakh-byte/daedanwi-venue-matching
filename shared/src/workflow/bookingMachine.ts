import type { BookingAction, BookingStatus } from '../types/booking.js';
import type { UserRole } from '../types/user.js';

export type TransitionActorRole = UserRole | 'SYSTEM';

export const ACTIVE_BOOKING_STATUSES: readonly BookingStatus[] = [
  'SUBMITTED',
  'UNDER_REVIEW',
  'SUPPLEMENT_REQUESTED',
  'CONDITIONALLY_APPROVED',
  'APPROVED',
  'CONTRACT_SIGNED',
  'PAYMENT_PENDING',
] as const;

export const EXPIRABLE_BOOKING_STATUSES: readonly BookingStatus[] = [
  'APPROVED',
  'CONTRACT_SIGNED',
  'PAYMENT_PENDING',
] as const;

export const TERMINAL_BOOKING_STATUSES: readonly BookingStatus[] = [
  'CONFIRMED',
  'REJECTED',
  'AUTO_CANCELLED',
  'CANCELLED',
] as const;

const ACTIVE_SET = new Set<BookingStatus>(ACTIVE_BOOKING_STATUSES);
const EXPIRABLE_SET = new Set<BookingStatus>(EXPIRABLE_BOOKING_STATUSES);
const TERMINAL_SET = new Set<BookingStatus>(TERMINAL_BOOKING_STATUSES);

export function isActiveBookingStatus(status: BookingStatus): boolean {
  return ACTIVE_SET.has(status);
}

export function isTerminalBookingStatus(status: BookingStatus): boolean {
  return TERMINAL_SET.has(status);
}

export function isExpirableBookingStatus(status: BookingStatus): boolean {
  return EXPIRABLE_SET.has(status);
}

interface ActionSpec {
  to: BookingStatus;
  allowedActors: readonly TransitionActorRole[];
  allowedFrom: (actorRole: TransitionActorRole) => readonly BookingStatus[];
  requiresReason?: boolean;
  requiresConditions?: boolean;
}

const ACTION_SPECS: Record<BookingAction, ActionSpec> = {
  START_REVIEW: {
    to: 'UNDER_REVIEW',
    allowedActors: ['PARTNER', 'ADMIN'],
    allowedFrom: () => ['SUBMITTED'],
  },
  REQUEST_SUPPLEMENT: {
    to: 'SUPPLEMENT_REQUESTED',
    allowedActors: ['PARTNER', 'ADMIN'],
    allowedFrom: () => ['UNDER_REVIEW'],
    requiresReason: true,
  },
  RESUBMIT_SUPPLEMENT: {
    to: 'UNDER_REVIEW',
    allowedActors: ['PLANNER'],
    allowedFrom: () => ['SUPPLEMENT_REQUESTED'],
  },
  CONDITIONAL_APPROVE: {
    to: 'CONDITIONALLY_APPROVED',
    allowedActors: ['PARTNER', 'ADMIN'],
    allowedFrom: () => ['UNDER_REVIEW'],
    requiresConditions: true,
  },
  ACCEPT_CONDITIONS: {
    to: 'APPROVED',
    allowedActors: ['PLANNER'],
    allowedFrom: () => ['CONDITIONALLY_APPROVED'],
  },
  APPROVE: {
    to: 'APPROVED',
    allowedActors: ['PARTNER', 'ADMIN'],
    allowedFrom: () => ['UNDER_REVIEW', 'CONDITIONALLY_APPROVED'],
  },
  REJECT: {
    to: 'REJECTED',
    allowedActors: ['PARTNER', 'ADMIN', 'SYSTEM'],
    allowedFrom: (actorRole) =>
      actorRole === 'SYSTEM'
        ? ACTIVE_BOOKING_STATUSES
        : ['UNDER_REVIEW', 'SUPPLEMENT_REQUESTED', 'CONDITIONALLY_APPROVED'],
    requiresReason: true,
  },
  SIGN_CONTRACT: {
    to: 'CONTRACT_SIGNED',
    allowedActors: ['PLANNER'],
    allowedFrom: () => ['APPROVED'],
  },
  INITIATE_PAYMENT: {
    to: 'PAYMENT_PENDING',
    allowedActors: ['PLANNER'],
    allowedFrom: () => ['CONTRACT_SIGNED', 'PAYMENT_PENDING'],
  },
  CONFIRM_PAYMENT: {
    to: 'CONFIRMED',
    allowedActors: ['PLANNER', 'SYSTEM', 'ADMIN'],
    allowedFrom: () => ['CONTRACT_SIGNED', 'PAYMENT_PENDING'],
  },
  AUTO_CANCEL: {
    to: 'AUTO_CANCELLED',
    allowedActors: ['SYSTEM', 'ADMIN'],
    allowedFrom: () => EXPIRABLE_BOOKING_STATUSES,
  },
  CANCEL: {
    to: 'CANCELLED',
    allowedActors: ['PLANNER', 'ADMIN'],
    allowedFrom: () => ACTIVE_BOOKING_STATUSES,
  },
};

export interface TransitionInput {
  from: BookingStatus;
  action: BookingAction;
  actorRole: TransitionActorRole;
  reason?: string | null;
  conditions?: string | null;
}

export type TransitionErrorCode =
  | 'FORBIDDEN_ACTOR'
  | 'TERMINAL_STATE'
  | 'INVALID_TRANSITION'
  | 'REASON_REQUIRED'
  | 'CONDITIONS_REQUIRED';

export type TransitionResult =
  | {
      ok: true;
      nextStatus: BookingStatus;
    }
  | {
      ok: false;
      errorCode: TransitionErrorCode;
      httpStatus: 403 | 409 | 422;
      message: string;
    };

export function evaluateTransition(input: TransitionInput): TransitionResult {
  const spec = ACTION_SPECS[input.action];

  // 1. Actor authorization check FIRST
  if (!spec.allowedActors.includes(input.actorRole)) {
    return {
      ok: false,
      errorCode: 'FORBIDDEN_ACTOR',
      httpStatus: 403,
      message: `권한(${input.actorRole})은 '${input.action}' 작업을 수행할 수 없습니다.`,
    };
  }

  // 2. Terminal state check
  if (isTerminalBookingStatus(input.from)) {
    return {
      ok: false,
      errorCode: 'TERMINAL_STATE',
      httpStatus: 409,
      message: `이미 종료된 상태('${input.from}')에서는 상태를 변경할 수 없습니다.`,
    };
  }

  // 3. Allowed source-state check
  const allowedSources = spec.allowedFrom(input.actorRole);
  if (!allowedSources.includes(input.from)) {
    return {
      ok: false,
      errorCode: 'INVALID_TRANSITION',
      httpStatus: 409,
      message: `현재 상태('${input.from}')에서는 '${input.action}' 작업을 수행할 수 없습니다.`,
    };
  }

  // 4. Required metadata checks
  if (spec.requiresReason && (!input.reason || input.reason.trim().length === 0)) {
    return {
      ok: false,
      errorCode: 'REASON_REQUIRED',
      httpStatus: 422,
      message: `'${input.action}' 작업을 수행하려면 사유를 입력해야 합니다.`,
    };
  }

  if (spec.requiresConditions && (!input.conditions || input.conditions.trim().length === 0)) {
    return {
      ok: false,
      errorCode: 'CONDITIONS_REQUIRED',
      httpStatus: 422,
      message: `'${input.action}' 작업을 수행하려면 승인 조건을 입력해야 합니다.`,
    };
  }

  return {
    ok: true,
    nextStatus: spec.to,
  };
}

export function getAllowedActions(
  status: BookingStatus,
  actorRole: TransitionActorRole,
): BookingAction[] {
  if (isTerminalBookingStatus(status)) {
    return [];
  }

  const actions: BookingAction[] = [];
  for (const [action, spec] of Object.entries(ACTION_SPECS) as Array<[BookingAction, ActionSpec]>) {
    if (spec.allowedActors.includes(actorRole) && spec.allowedFrom(actorRole).includes(status)) {
      actions.push(action);
    }
  }
  return actions;
}
