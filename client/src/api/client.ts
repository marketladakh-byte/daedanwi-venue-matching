export interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
    details?: unknown;
  };
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function apiFetch<T = Record<string, unknown>>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (!(init.body instanceof FormData) && init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers,
  });

  const contentType = res.headers.get('content-type') ?? '';
  if (!res.ok) {
    let errBody: ApiErrorBody = {};
    if (contentType.includes('application/json')) {
      try {
        errBody = (await res.json()) as ApiErrorBody;
      } catch {
        // ignore
      }
    }
    throw new ApiClientError(
      res.status,
      errBody.error?.code ?? 'REQUEST_FAILED',
      errBody.error?.message ?? `요청이 실패했습니다 (HTTP ${res.status})`,
      errBody.error?.details,
    );
  }

  if (res.status === 204) {
    return {} as T;
  }

  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }
  return {} as T;
}

export function formatKrw(amount: number): string {
  return `${Math.round(amount).toLocaleString('ko-KR')}원`;
}

export const REGION_LABELS: Record<string, string> = {
  CAPITAL: '수도권',
  CHUNGCHEONG: '충청권',
  HONAM: '호남권',
  YEONGNAM: '영남권',
  GANGWON_JEJU: '강원/제주권',
};

export const SEAT_TIER_LABELS: Record<string, string> = {
  SMALL: '소극장 (<300석)',
  MEDIUM: '중극장 (300~999석)',
  LARGE: '대극장 (1,000석+)',
};

export const VENUE_TYPE_LABELS: Record<string, string> = {
  PUBLIC: '공공 공연장',
  PRIVATE: '민간 공연장',
  DAEHAKRO_SMALL: '대학로 소극장',
  CONCERT_HALL: '콘서트홀',
  ARTS_CENTER: '예술의전당/문화회관',
  MULTI_PURPOSE: '복합문화공간',
  OUTDOOR: '야외공연장',
  OTHER: '기타',
};

export const SLOT_LABELS: Record<string, string> = {
  MORNING: '오전 (09:00~12:00)',
  AFTERNOON: '오후 (13:00~17:00)',
  EVENING: '야간 (18:00~22:00)',
  LATE_NIGHT_SETUP: '심야 셋업 (22:00~02:00)',
  FULL_DAY: '전일 (09:00~22:00)',
};

export const SLOT_SHORT_LABELS: Record<string, string> = {
  MORNING: '오전',
  AFTERNOON: '오후',
  EVENING: '야간',
  LATE_NIGHT_SETUP: '심야',
  FULL_DAY: '전일',
};

export const SLOT_STATUS_LABELS: Record<string, string> = {
  AVAILABLE: '가능',
  PENDING: '대기',
  OCCUPIED: '점유',
};

export const BOOKING_STATUS_LABELS: Record<string, string> = {
  SUBMITTED: '신청 완료',
  UNDER_REVIEW: '서류 심사 중',
  SUPPLEMENT_REQUESTED: '보완 대기',
  CONDITIONALLY_APPROVED: '조건부 승인',
  APPROVED: '승인 완료',
  CONTRACT_SIGNED: '계약서 전자서명 완료',
  PAYMENT_PENDING: '결제 대기',
  CONFIRMED: '최종 확정',
  REJECTED: '반려',
  AUTO_CANCELLED: '기한 만료 자동 취소',
  CANCELLED: '신청 취소',
};
