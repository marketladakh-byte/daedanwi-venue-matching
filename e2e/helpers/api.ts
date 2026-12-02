import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import {
  request as playwrightRequest,
  type APIRequestContext,
  type APIResponse,
} from '@playwright/test';
import {
  CHEONGJU_VENUE_NAME,
  DEFAULT_BASE_URL,
  DEMO_ACCOUNTS,
  MAINTENANCE_KEY,
  type BookingDocType,
  type DemoRoleKey,
  type PaymentMethod,
  type PaymentType,
  type RegionCode,
  type ScheduleBlockType,
  type TimeSlot,
  type UserRole,
} from './constants';
import {
  buildAppendix1VenuePayload,
  submitCompleteBooking,
  type BookingAncillaryItemInput,
  type BookingPayload,
  type UploadFilePayload,
} from './fixtures';
import { uniqueTag } from './slotAllocator';

/**
 * Typed opaque-box REST API client covering 100% of PROJECT.md § Interface Contracts § 2.
 * Supports isolated HTTP-only Cookie sessions AND cookie-less Authorization: Bearer auth.
 */

export type AuthMode = 'cookie' | 'bearer' | 'none';

export interface ApiErrorDetail {
  code?: string;
  message?: string;
  details?: unknown;
}

export interface ApiErrorEnvelope {
  error: ApiErrorDetail;
}

export interface ApiResult<T = Record<string, unknown>> {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: T;
  rawText: string;
  buffer?: Buffer;
}

export interface QueryParams {
  [key: string]: string | number | boolean | undefined | null;
}

export interface RawRequestOptions {
  query?: QueryParams;
  data?: unknown;
  multipart?: Record<string, string | number | boolean | UploadFilePayload>;
  headers?: Record<string, string>;
  binary?: boolean;
}

export function unwrapData<T = Record<string, unknown>>(parsed: unknown): T {
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    'data' in parsed &&
    !('error' in parsed)
  ) {
    const obj = parsed as Record<string, unknown>;
    const nonMetaKeys = Object.keys(obj).filter(
      (k) => k !== 'data' && k !== 'ok' && k !== 'meta',
    );
    if (
      nonMetaKeys.length === 0 &&
      obj.data !== null &&
      typeof obj.data === 'object'
    ) {
      return obj.data as T;
    }
  }
  return parsed as T;
}

export function extractList<T = Record<string, unknown>>(
  body: unknown,
  ...candidateKeys: string[]
): T[] {
  if (Array.isArray(body)) {
    return body as T[];
  }
  const unwrapped = unwrapData<Record<string, unknown>>(body);
  if (Array.isArray(unwrapped)) {
    return unwrapped as T[];
  }
  if (unwrapped && typeof unwrapped === 'object') {
    for (const key of [
      ...candidateKeys,
      'items',
      'data',
      'list',
      'results',
      'rows',
    ]) {
      const val = unwrapped[key];
      if (Array.isArray(val)) {
        return val as T[];
      }
    }
  }
  return [];
}

export function extractId(obj: unknown): string {
  if (typeof obj === 'string' || typeof obj === 'number') {
    return String(obj);
  }
  const unwrapped = unwrapData<Record<string, unknown>>(obj);
  if (unwrapped && typeof unwrapped === 'object') {
    const direct = unwrapped.id ?? unwrapped._id;
    if (direct !== undefined && direct !== null) {
      return String(direct);
    }
    for (const nestedKey of [
      'booking',
      'venue',
      'user',
      'plan',
      'tourPlan',
      'stop',
      'region',
      'ticket',
      'document',
      'notification',
    ]) {
      const nested = unwrapped[nestedKey];
      if (nested && typeof nested === 'object' && 'id' in nested) {
        const nestedId = (nested as Record<string, unknown>).id;
        if (nestedId !== undefined && nestedId !== null) {
          return String(nestedId);
        }
      }
    }
  }
  throw new Error(
    `Unable to extract entity ID from payload: ${JSON.stringify(obj)?.slice(0, 300)}`,
  );
}

export function extractBooking(body: unknown): Record<string, unknown> {
  const unwrapped = unwrapData<Record<string, unknown>>(body);
  if (
    unwrapped &&
    typeof unwrapped === 'object' &&
    unwrapped.booking &&
    typeof unwrapped.booking === 'object'
  ) {
    return unwrapped.booking as Record<string, unknown>;
  }
  return unwrapped ?? {};
}

export function extractVenue(body: unknown): Record<string, unknown> {
  const unwrapped = unwrapData<Record<string, unknown>>(body);
  if (
    unwrapped &&
    typeof unwrapped === 'object' &&
    unwrapped.venue &&
    typeof unwrapped.venue === 'object'
  ) {
    return unwrapped.venue as Record<string, unknown>;
  }
  return unwrapped ?? {};
}

export function extractQueueNumber(body: unknown): number {
  const unwrapped = unwrapData<Record<string, unknown>>(body);
  if (!unwrapped || typeof unwrapped !== 'object') {
    throw new Error('Cannot extract queueNumber from empty response');
  }

  const booking = extractBooking(unwrapped);
  const directBookingQ = booking.queueNumber ?? booking.queue_number;
  if (typeof directBookingQ === 'number') {
    return directBookingQ;
  }

  const qNums = unwrapped.queueNumbers ?? unwrapped.queue_numbers;
  if (Array.isArray(qNums) && qNums.length > 0) {
    const first = qNums[0];
    if (typeof first === 'number') return first;
    if (first && typeof first === 'object') {
      const rec = first as Record<string, unknown>;
      const qVal = rec.queueNumber ?? rec.queue_number;
      if (typeof qVal === 'number') return qVal;
    }
  } else if (qNums && typeof qNums === 'object') {
    const vals = Object.values(qNums as Record<string, unknown>);
    const num = vals.find((v) => typeof v === 'number');
    if (typeof num === 'number') return num;
  }

  const bookingSlots = booking.slots;
  if (Array.isArray(bookingSlots) && bookingSlots.length > 0) {
    const firstSlot = bookingSlots[0] as Record<string, unknown>;
    const slotQ = firstSlot.queueNumber ?? firstSlot.queue_number;
    if (typeof slotQ === 'number') return slotQ;
  }

  throw new Error(
    `Unable to extract queueNumber from response: ${JSON.stringify(unwrapped).slice(0, 300)}`,
  );
}

export function expectStatus(
  res: ApiResult<unknown>,
  expected: number | number[],
  context = 'API call',
): void {
  const allowed = Array.isArray(expected) ? expected : [expected];
  if (!allowed.includes(res.status)) {
    throw new Error(
      `${context}: expected HTTP ${allowed.join(' or ')}, got ${res.status}. Body: ${res.rawText.slice(0, 500)}`,
    );
  }
}

export function assertErrorEnvelope(
  res: ApiResult<unknown>,
  expectedStatuses: number | number[],
  context = 'Error API call',
): ApiErrorEnvelope {
  expectStatus(res, expectedStatuses, context);
  const body = res.body as Record<string, unknown> | undefined;
  const errObj =
    body && typeof body === 'object' && body.error && typeof body.error === 'object'
      ? (body.error as ApiErrorDetail)
      : null;

  if (!errObj || (!errObj.code && !errObj.message)) {
    throw new Error(
      `${context}: expected uniform error envelope { error: { code, message } }, got: ${res.rawText.slice(0, 400)}`,
    );
  }

  return { error: errObj };
}

function buildQueryString(query?: QueryParams): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null) {
      params.set(k, String(v));
    }
  }
  const str = params.toString();
  return str ? `?${str}` : '';
}

function normalizeHeaders(
  raw: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    out[k.toLowerCase()] = v;
  }
  return out;
}

export class ApiClient {
  private readonly ctx: APIRequestContext;
  private readonly authMode: AuthMode;
  private token: string | null;

  constructor(ctx: APIRequestContext, authMode: AuthMode = 'cookie', token: string | null = null) {
    this.ctx = ctx;
    this.authMode = authMode;
    this.token = token;
  }

  async dispose(): Promise<void> {
    await this.ctx.dispose();
  }

  getAuthMode(): AuthMode {
    return this.authMode;
  }

  getToken(): string | null {
    return this.token;
  }

  setToken(token: string | null): void {
    this.token = token;
  }

  private buildHeaders(
    extra?: Record<string, string>,
  ): Record<string, string> {
    const headers: Record<string, string> = {
      'Accept-Language': 'ko-KR,ko;q=0.9',
      ...extra,
    };
    if (this.authMode === 'bearer' && this.token && !headers.Authorization) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    return headers;
  }

  private async toResult<T>(
    response: APIResponse,
    binary = false,
  ): Promise<ApiResult<T>> {
    const status = response.status();
    const ok = response.ok();
    const headers = normalizeHeaders(response.headers());

    if (binary) {
      const buffer = await response.body();
      let parsedBody: unknown = undefined;
      let rawText = '';
      const ct = headers['content-type'] ?? '';
      if (ct.includes('application/json') || !ok) {
        rawText = buffer.toString('utf8');
        try {
          parsedBody = JSON.parse(rawText);
        } catch {
          parsedBody = rawText;
        }
      }
      return {
        status,
        ok,
        headers,
        body: unwrapData<T>(parsedBody),
        rawText,
        buffer,
      };
    }

    const rawText = await response.text();
    let parsed: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = rawText;
      }
    }

    return {
      status,
      ok,
      headers,
      body: unwrapData<T>(parsed),
      rawText,
    };
  }

  async rawRequest<T = Record<string, unknown>>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    routePath: string,
    opts: RawRequestOptions = {},
  ): Promise<ApiResult<T>> {
    const url = `${routePath}${buildQueryString(opts.query)}`;
    const headers = this.buildHeaders(opts.headers);

    let response: APIResponse;
    const reqOpts: {
      headers: Record<string, string>;
      data?: unknown;
      multipart?: Record<string, string | number | boolean | UploadFilePayload>;
    } = { headers };

    if (opts.multipart) {
      reqOpts.multipart = opts.multipart;
    } else if (opts.data !== undefined) {
      reqOpts.data = opts.data;
    }

    switch (method) {
      case 'GET':
        response = await this.ctx.get(url, { headers });
        break;
      case 'POST':
        response = await this.ctx.post(url, reqOpts);
        break;
      case 'PUT':
        response = await this.ctx.put(url, reqOpts);
        break;
      case 'PATCH':
        response = await this.ctx.patch(url, reqOpts);
        break;
      case 'DELETE':
        response = await this.ctx.delete(url, reqOpts);
        break;
    }

    return this.toResult<T>(response, Boolean(opts.binary));
  }

  // ---- Health & System ----

  getHealth() {
    return this.rawRequest<{ status: string; db: string; timestamp: string }>(
      'GET',
      '/api/health',
    );
  }

  runMaintenance(opts?: { maintenanceKey?: string; asOf?: string }) {
    const headers: Record<string, string> = {};
    if (opts?.maintenanceKey) {
      headers['X-Maintenance-Key'] = opts.maintenanceKey;
    }
    const data = opts?.asOf ? { asOf: opts.asOf } : undefined;
    return this.rawRequest<{
      expiredCount: number;
      dDayRemindersSent: number;
    }>('POST', '/api/system/run-maintenance', { headers, data });
  }

  // ---- Auth ----

  async register(payload: {
    email: string;
    password: string;
    name: string;
    role: string;
    organization?: string;
    phone?: string;
    businessRegNo?: string;
  }) {
    const res = await this.rawRequest<{
      user: Record<string, unknown>;
      token: string;
    }>('POST', '/api/auth/register', { data: payload });
    if (res.ok && res.body?.token) {
      this.token = String(res.body.token);
    }
    return res;
  }

  async login(email: string, password: string) {
    const res = await this.rawRequest<{
      user: Record<string, unknown>;
      token: string;
    }>('POST', '/api/auth/login', { data: { email, password } });
    if (res.ok && res.body?.token) {
      this.token = String(res.body.token);
    }
    return res;
  }

  async logout() {
    const res = await this.rawRequest<{ ok: boolean }>(
      'POST',
      '/api/auth/logout',
    );
    if (res.ok) {
      this.token = null;
    }
    return res;
  }

  me() {
    return this.rawRequest<{ user: Record<string, unknown> }>(
      'GET',
      '/api/auth/me',
    );
  }

  // ---- Regions & Venues ----

  getRegions() {
    return this.rawRequest<{ regions: Array<Record<string, unknown>> }>(
      'GET',
      '/api/regions',
    );
  }

  getVenues(query?: {
    region?: string;
    sido?: string;
    sigungu?: string;
    seatTier?: string;
    venueType?: string;
    dateFrom?: string;
    dateTo?: string;
    q?: string;
    month?: string;
    sort?: string;
    page?: number;
    limit?: number;
  }) {
    return this.rawRequest<{
      items: Array<Record<string, unknown>>;
      total: number;
      page: number;
      limit: number;
    }>('GET', '/api/venues', { query });
  }

  getVenuesMap(query?: {
    region?: string;
    seatTier?: string;
    venueType?: string;
    q?: string;
    month?: string;
    neLat?: number;
    neLng?: number;
    swLat?: number;
    swLng?: number;
  }) {
    return this.rawRequest<{
      month: string;
      regionSummary: Array<Record<string, unknown>>;
      pins: Array<Record<string, unknown>>;
    }>('GET', '/api/venues/map', { query });
  }

  getVenue(id: string | number) {
    return this.rawRequest<{ venue: Record<string, unknown> }>(
      'GET',
      `/api/venues/${id}`,
    );
  }

  getVenueEquipmentPdf(id: string | number) {
    return this.rawRequest<Record<string, unknown>>(
      'GET',
      `/api/venues/${id}/equipment-pdf`,
      { binary: true },
    );
  }

  getVenueAvailability(id: string | number, from: string, to: string) {
    return this.rawRequest<{
      venueId: string | number;
      from: string;
      to: string;
      allowLateNightWork: boolean;
      days: Array<{
        date: string;
        slots: Record<
          string,
          {
            status: string;
            blockSource?: string | null;
            blockTitle?: string | null;
            queueCount: number;
            phases?: Array<Record<string, unknown>>;
          }
        >;
      }>;
    }>('GET', `/api/venues/${id}/availability`, { query: { from, to } });
  }

  // ---- Tour Planner ----

  listTourPlans() {
    return this.rawRequest<Record<string, unknown>>('GET', '/api/tour-plans');
  }

  createTourPlan(body: { title: string; description?: string }) {
    return this.rawRequest<Record<string, unknown>>('POST', '/api/tour-plans', {
      data: body,
    });
  }

  getTourPlan(id: string | number) {
    return this.rawRequest<Record<string, unknown>>(
      'GET',
      `/api/tour-plans/${id}`,
    );
  }

  updateTourPlan(
    id: string | number,
    body: { title?: string; description?: string },
  ) {
    return this.rawRequest<Record<string, unknown>>(
      'PATCH',
      `/api/tour-plans/${id}`,
      { data: body },
    );
  }

  deleteTourPlan(id: string | number) {
    return this.rawRequest<Record<string, unknown>>(
      'DELETE',
      `/api/tour-plans/${id}`,
    );
  }

  addTourStop(
    id: string | number,
    body: {
      venueId: string | number;
      slotDate: string;
      timeSlot: TimeSlot | string;
      notes?: string;
    },
  ) {
    return this.rawRequest<Record<string, unknown>>(
      'POST',
      `/api/tour-plans/${id}/stops`,
      { data: body },
    );
  }

  removeTourStop(id: string | number, stopId: string | number) {
    return this.rawRequest<Record<string, unknown>>(
      'DELETE',
      `/api/tour-plans/${id}/stops/${stopId}`,
    );
  }

  compareTourPlan(id: string | number) {
    return this.rawRequest<{
      plan: Record<string, unknown>;
      stops: Array<Record<string, unknown>>;
      venues: Array<Record<string, unknown>>;
      dates: string[];
      grid: unknown;
      conflicts: Array<Record<string, unknown>>;
      unavailableStops: Array<Record<string, unknown>>;
      estimatedTotalKrw: number;
    }>('GET', `/api/tour-plans/${id}/compare`);
  }

  // ---- Bookings, Documents, Workflow, E-Sign & Payment ----

  createBooking(
    payload: BookingPayload | Record<string, unknown>,
    files?: Record<string, UploadFilePayload>,
  ) {
    if (files && Object.keys(files).length > 0) {
      const multipart: Record<
        string,
        string | number | boolean | UploadFilePayload
      > = {};
      for (const [k, v] of Object.entries(payload)) {
        if (v === undefined || v === null) continue;
        if (typeof v === 'object') {
          multipart[k] = JSON.stringify(v);
        } else {
          multipart[k] = v as string | number | boolean;
        }
      }
      for (const [docKey, filePayload] of Object.entries(files)) {
        multipart[docKey] = filePayload;
      }
      return this.rawRequest<Record<string, unknown>>('POST', '/api/bookings', {
        multipart,
      });
    }

    return this.rawRequest<Record<string, unknown>>('POST', '/api/bookings', {
      data: payload,
    });
  }

  listBookings(query?: {
    status?: string;
    venueId?: string | number;
    region?: string;
  }) {
    return this.rawRequest<Record<string, unknown>>('GET', '/api/bookings', {
      query,
    });
  }

  getBooking(id: string | number) {
    return this.rawRequest<Record<string, unknown>>(
      'GET',
      `/api/bookings/${id}`,
    );
  }

  uploadBookingDocument(
    id: string | number,
    docType: BookingDocType | string,
    file: UploadFilePayload,
    extra?: { supplementNote?: string },
  ) {
    const multipart: Record<
      string,
      string | number | boolean | UploadFilePayload
    > = {
      docType,
      file,
    };
    if (extra?.supplementNote !== undefined) {
      multipart.supplementNote = extra.supplementNote;
    }
    return this.rawRequest<Record<string, unknown>>(
      'POST',
      `/api/bookings/${id}/documents`,
      { multipart },
    );
  }

  downloadBookingDocument(id: string | number, docId: string | number) {
    return this.rawRequest<Record<string, unknown>>(
      'GET',
      `/api/bookings/${id}/documents/${docId}`,
      { binary: true },
    );
  }

  transitionBooking(
    id: string | number,
    body: {
      action: string;
      reason?: string;
      conditions?: string;
      paymentDeadlineBusinessDays?: number;
    },
  ) {
    return this.rawRequest<Record<string, unknown>>(
      'POST',
      `/api/bookings/${id}/transition`,
      { data: body },
    );
  }

  signContract(
    id: string | number,
    body: { signerName?: string; signatureData?: string } = {
      signerName: '공연기획자 대표',
      signatureData: 'E2E_ELECTRONIC_SIGNATURE_VERIFIED',
    },
  ) {
    return this.rawRequest<Record<string, unknown>>(
      'POST',
      `/api/bookings/${id}/contract/sign`,
      { data: body },
    );
  }

  downloadContractPdf(id: string | number) {
    return this.rawRequest<Record<string, unknown>>(
      'GET',
      `/api/bookings/${id}/contract/pdf`,
      { binary: true },
    );
  }

  payBooking(
    id: string | number,
    body: {
      method: PaymentMethod | string;
      paymentType: PaymentType | string;
      idempotencyKey?: string;
    },
  ) {
    return this.rawRequest<Record<string, unknown>>(
      'POST',
      `/api/bookings/${id}/payments`,
      { data: body },
    );
  }

  // ---- Notifications ----

  listNotifications() {
    return this.rawRequest<Record<string, unknown>>(
      'GET',
      '/api/notifications',
    );
  }

  markNotificationRead(id: string | number) {
    return this.rawRequest<Record<string, unknown>>(
      'PATCH',
      `/api/notifications/${id}/read`,
    );
  }

  markAllNotificationsRead() {
    return this.rawRequest<Record<string, unknown>>(
      'POST',
      '/api/notifications/read-all',
    );
  }

  // ---- Partner Portal ----

  listPartnerVenues() {
    return this.rawRequest<Record<string, unknown>>(
      'GET',
      '/api/partner/venues',
    );
  }

  createPartnerVenue(body: Record<string, unknown>) {
    return this.rawRequest<Record<string, unknown>>(
      'POST',
      '/api/partner/venues',
      { data: body },
    );
  }

  updatePartnerVenue(id: string | number, body: Record<string, unknown>) {
    return this.rawRequest<Record<string, unknown>>(
      'PUT',
      `/api/partner/venues/${id}`,
      { data: body },
    );
  }

  uploadVenueEquipmentPdf(id: string | number, file: UploadFilePayload) {
    return this.rawRequest<Record<string, unknown>>(
      'POST',
      `/api/partner/venues/${id}/equipment-pdf`,
      { multipart: { file } },
    );
  }

  updateVenueSchedule(
    id: string | number,
    body: {
      date: string;
      timeSlot: TimeSlot | string;
      blockType: ScheduleBlockType | string;
      title?: string;
    },
  ) {
    return this.rawRequest<Record<string, unknown>>(
      'PUT',
      `/api/partner/venues/${id}/schedules`,
      { data: body },
    );
  }

  getPartnerAnalytics(query: {
    venueId: string | number;
    from?: string;
    to?: string;
  }) {
    return this.rawRequest<{
      occupancy: {
        totalPct: number;
        externalRentalPct: number;
        houseEventPct: number;
        occupiedSlots: number;
        totalSlots: number;
      };
      peerViews: {
        venueDaily: Array<Record<string, unknown>>;
        regionalAvgDaily: Array<Record<string, unknown>>;
        peerCount: number;
        insufficientPeers: boolean;
      };
      revenue: {
        baseFeeKrw: number;
        ancillaryFeeKrw: number;
        vatKrw: number;
        totalKrw: number;
        settlements: Array<Record<string, unknown>>;
      };
    }>('GET', '/api/partner/analytics', { query });
  }

  // ---- Planner Analytics & Exports ----

  getPlannerAnalytics(query?: {
    from?: string;
    to?: string;
    region?: string;
    status?: string;
  }) {
    return this.rawRequest<{
      byRegion: Array<Record<string, unknown>>;
      activeBookings: Array<Record<string, unknown>>;
      totalPaidKrw: number;
      settlements: Array<Record<string, unknown>>;
    }>('GET', '/api/planner/analytics', { query });
  }

  exportPlannerAnalytics(
    format?: string,
    query?: { from?: string; to?: string; region?: string; status?: string },
  ) {
    return this.rawRequest<Record<string, unknown>>(
      'GET',
      '/api/planner/analytics/export',
      {
        query: { ...query, ...(format !== undefined ? { format } : {}) },
        binary: true,
      },
    );
  }

  // ---- Admin Portal ----

  listAdminRegions() {
    return this.rawRequest<Record<string, unknown>>(
      'GET',
      '/api/admin/regions',
    );
  }

  createAdminRegion(body: Record<string, unknown>) {
    return this.rawRequest<Record<string, unknown>>(
      'POST',
      '/api/admin/regions',
      { data: body },
    );
  }

  updateAdminRegion(id: string | number, body: Record<string, unknown>) {
    return this.rawRequest<Record<string, unknown>>(
      'PUT',
      `/api/admin/regions/${id}`,
      { data: body },
    );
  }

  deleteAdminRegion(id: string | number) {
    return this.rawRequest<Record<string, unknown>>(
      'DELETE',
      `/api/admin/regions/${id}`,
    );
  }

  listAdminPartners() {
    return this.rawRequest<Record<string, unknown>>(
      'GET',
      '/api/admin/partners',
    );
  }

  approvePartner(
    id: string | number,
    body: { status: string; reason?: string },
  ) {
    return this.rawRequest<Record<string, unknown>>(
      'PATCH',
      `/api/admin/partners/${id}/approval`,
      { data: body },
    );
  }

  listAdminVenues() {
    return this.rawRequest<Record<string, unknown>>('GET', '/api/admin/venues');
  }

  approveVenue(
    id: string | number,
    body: { status: string; reason?: string },
  ) {
    return this.rawRequest<Record<string, unknown>>(
      'PATCH',
      `/api/admin/venues/${id}/approval`,
      { data: body },
    );
  }

  updateAdminVenue(id: string | number, body: Record<string, unknown>) {
    return this.rawRequest<Record<string, unknown>>(
      'PUT',
      `/api/admin/venues/${id}`,
      { data: body },
    );
  }

  listAdminUsers() {
    return this.rawRequest<Record<string, unknown>>('GET', '/api/admin/users');
  }

  updateUserRole(id: string | number, role: UserRole | string) {
    return this.rawRequest<Record<string, unknown>>(
      'PATCH',
      `/api/admin/users/${id}/role`,
      { data: { role } },
    );
  }

  getAdminAnalytics() {
    return this.rawRequest<Record<string, unknown>>(
      'GET',
      '/api/admin/analytics',
    );
  }

  listCsTickets() {
    return this.rawRequest<Record<string, unknown>>('GET', '/api/cs-tickets');
  }

  createCsTicket(body: {
    subject: string;
    body?: string;
    content?: string;
    category?: string;
  }) {
    const payload = {
      subject: body.subject,
      body: body.body ?? body.content ?? '',
      content: body.content ?? body.body ?? '',
      ...(body.category ? { category: body.category } : {}),
    };
    return this.rawRequest<Record<string, unknown>>('POST', '/api/cs-tickets', {
      data: payload,
    });
  }

  resolveCsTicket(
    id: string | number,
    body: { status: string; adminReply?: string },
  ) {
    return this.rawRequest<Record<string, unknown>>(
      'PATCH',
      `/api/admin/cs-tickets/${id}`,
      { data: body },
    );
  }
}

// ---- Client & User Factories ----

export async function createAnonymousClient(
  baseURL: string = DEFAULT_BASE_URL,
): Promise<ApiClient> {
  const ctx = await playwrightRequest.newContext({ baseURL });
  return new ApiClient(ctx, 'none', null);
}

export async function createBearerClient(
  token: string,
  baseURL: string = DEFAULT_BASE_URL,
): Promise<ApiClient> {
  const ctx = await playwrightRequest.newContext({ baseURL });
  return new ApiClient(ctx, 'bearer', token);
}

export async function loginAs(
  roleKey: DemoRoleKey,
  opts?: { authMode?: 'cookie' | 'bearer'; baseURL?: string },
): Promise<{
  client: ApiClient;
  user: Record<string, unknown>;
  token: string;
}> {
  const account = DEMO_ACCOUNTS[roleKey];
  const authMode = opts?.authMode ?? 'cookie';
  const baseURL = opts?.baseURL ?? DEFAULT_BASE_URL;

  if (authMode === 'bearer') {
    // Perform login on a throwaway context so the returned Bearer client has ZERO cookies.
    const loginCtx = await playwrightRequest.newContext({ baseURL });
    const loginClient = new ApiClient(loginCtx, 'none');
    try {
      const res = await loginClient.login(account.email, account.password);
      expectStatus(res, 200, `loginAs(${roleKey}, bearer)`);
      const token = String(res.body.token ?? '');
      if (!token) {
        throw new Error(`loginAs(${roleKey}) did not return a JWT token`);
      }
      const bearerCtx = await playwrightRequest.newContext({ baseURL });
      const client = new ApiClient(bearerCtx, 'bearer', token);
      return {
        client,
        user: (res.body.user ?? {}) as Record<string, unknown>,
        token,
      };
    } finally {
      await loginClient.dispose();
    }
  }

  const ctx = await playwrightRequest.newContext({ baseURL });
  const client = new ApiClient(ctx, 'cookie');
  const res = await client.login(account.email, account.password);
  if (!res.ok) {
    await client.dispose();
    expectStatus(res, 200, `loginAs(${roleKey}, cookie)`);
  }
  return {
    client,
    user: (res.body.user ?? {}) as Record<string, unknown>,
    token: String(res.body.token ?? ''),
  };
}

export async function registerFreshUser(opts: {
  role: 'PLANNER' | 'PARTNER';
  prefix: string;
  name?: string;
  organization?: string;
  phone?: string;
  businessRegNo?: string;
  password?: string;
  authMode?: 'cookie' | 'bearer';
  baseURL?: string;
}): Promise<{
  client: ApiClient;
  user: Record<string, unknown>;
  token: string;
  email: string;
  password: string;
}> {
  const safePrefix = opts.prefix.replace(/[^a-zA-Z0-9_-]/g, '_').toLowerCase();
  const rand = crypto.randomBytes(3).toString('hex');
  const email = `e2e_${safePrefix}_${Date.now()}_${rand}@test.kr`;
  const password = opts.password ?? 'TestPass1234!';
  const authMode = opts.authMode ?? 'cookie';
  const baseURL = opts.baseURL ?? DEFAULT_BASE_URL;

  const payload = {
    email,
    password,
    name: opts.name ?? `테스트_${safePrefix}`,
    role: opts.role,
    organization: opts.organization ?? `테스트기관_${safePrefix}`,
    phone: opts.phone ?? '010-9876-5432',
    businessRegNo: opts.businessRegNo ?? '123-45-67890',
  };

  if (authMode === 'bearer') {
    const regCtx = await playwrightRequest.newContext({ baseURL });
    const regClient = new ApiClient(regCtx, 'none');
    try {
      const res = await regClient.register(payload);
      expectStatus(res, 201, `registerFreshUser(${opts.prefix}, bearer)`);
      const token = String(res.body.token ?? '');
      const bearerCtx = await playwrightRequest.newContext({ baseURL });
      const client = new ApiClient(bearerCtx, 'bearer', token);
      return {
        client,
        user: (res.body.user ?? {}) as Record<string, unknown>,
        token,
        email,
        password,
      };
    } finally {
      await regClient.dispose();
    }
  }

  const ctx = await playwrightRequest.newContext({ baseURL });
  const client = new ApiClient(ctx, 'cookie');
  const res = await client.register(payload);
  if (res.status !== 201) {
    await client.dispose();
    expectStatus(res, 201, `registerFreshUser(${opts.prefix}, cookie)`);
  }
  return {
    client,
    user: (res.body.user ?? {}) as Record<string, unknown>,
    token: String(res.body.token ?? ''),
    email,
    password,
  };
}

// ---- Dynamic Seed Discovery & High-Level Orchestration Helpers ----

export async function findCheongjuVenue(
  client: ApiClient,
): Promise<Record<string, unknown>> {
  const res = await client.getVenues({ q: '청주예술의전당', limit: 20 });
  expectStatus(res, 200, 'findCheongjuVenue');
  const items = extractList(res.body, 'items');
  const found =
    items.find((v) => String(v.nameKo ?? v.name_ko ?? '').includes('청주예술의전당')) ??
    items[0];
  if (!found) {
    throw new Error(
      `Seeded venue "${CHEONGJU_VENUE_NAME}" not found via GET /api/venues?q=청주예술의전당`,
    );
  }
  return found;
}

export async function findVenueByRegion(
  client: ApiClient,
  regionCode: RegionCode,
): Promise<Record<string, unknown>> {
  const res = await client.getVenues({ region: regionCode, limit: 20 });
  expectStatus(res, 200, `findVenueByRegion(${regionCode})`);
  const items = extractList(res.body, 'items');
  if (items.length === 0) {
    throw new Error(`No approved venue found in region ${regionCode}`);
  }
  return items[0];
}

export async function findVenueByLateNightFlag(
  client: ApiClient,
  allowLateNightWork: boolean,
): Promise<Record<string, unknown> | null> {
  const res = await client.getVenues({ limit: 100 });
  expectStatus(res, 200, 'findVenueByLateNightFlag');
  const items = extractList(res.body, 'items');
  for (const item of items) {
    const id = extractId(item);
    const detailRes = await client.getVenue(id);
    if (!detailRes.ok) continue;
    const venue = extractVenue(detailRes.body);
    const restrictions = (venue.restrictions ?? {}) as Record<string, unknown>;
    const flag =
      venue.allowLateNightWork ??
      venue.allow_late_night_work ??
      restrictions.allowLateNightWork ??
      restrictions.allow_late_night_work;
    if (Boolean(flag) === allowLateNightWork) {
      return venue;
    }
  }
  return null;
}

export async function findVenuesByPartner(
  partnerClient: ApiClient,
): Promise<Record<string, unknown>[]> {
  const res = await partnerClient.listPartnerVenues();
  expectStatus(res, 200, 'findVenuesByPartner');
  return extractList(res.body, 'venues', 'items');
}

export async function createApprovedTestVenue(
  partnerClient: ApiClient,
  adminClient: ApiClient,
  overrides: Record<string, unknown> = {},
): Promise<{ venueId: string; venue: Record<string, unknown> }> {
  const payload = buildAppendix1VenuePayload(overrides);
  const createRes = await partnerClient.createPartnerVenue(payload);
  expectStatus(createRes, [200, 201], 'createApprovedTestVenue:create');
  const venueId = extractId(createRes.body);

  const approveRes = await adminClient.approveVenue(venueId, {
    status: 'APPROVED',
  });
  expectStatus(approveRes, 200, 'createApprovedTestVenue:approve');

  const detailRes = await adminClient.getVenue(venueId);
  expectStatus(detailRes, 200, 'createApprovedTestVenue:getVenue');
  return { venueId, venue: extractVenue(detailRes.body) };
}

export interface DriveConfirmedOptions {
  plannerClient: ApiClient;
  partnerClient: ApiClient;
  venueId: string | number;
  slotDate: string;
  timeSlot: TimeSlot;
  method?: PaymentMethod;
  paymentType?: PaymentType;
  ancillaryItems?: BookingAncillaryItemInput[];
  performanceTitle?: string;
  expectedAudienceCount?: number;
  tourPlanId?: string | number;
  idempotencyKey?: string;
}

/**
 * Drives a booking strictly through public REST endpoints:
 * submitCompleteBooking -> START_REVIEW -> APPROVE -> signContract -> payBooking -> CONFIRMED.
 */
export async function driveBookingToConfirmed(
  opts: DriveConfirmedOptions,
): Promise<{
  bookingId: string;
  booking: Record<string, unknown>;
  queueNumber: number;
  contract: Record<string, unknown>;
  payment: Record<string, unknown>;
}> {
  const createRes = await submitCompleteBooking(opts.plannerClient, {
    venueId: opts.venueId,
    slotDate: opts.slotDate,
    timeSlot: opts.timeSlot,
    ancillaryItems: opts.ancillaryItems,
    performanceTitle: opts.performanceTitle,
    expectedAudienceCount: opts.expectedAudienceCount,
    tourPlanId: opts.tourPlanId,
  });
  expectStatus(createRes, 201, 'driveBookingToConfirmed:createBooking');
  const bookingId = extractId(createRes.body);
  const queueNumber = extractQueueNumber(createRes.body);

  const reviewRes = await opts.partnerClient.transitionBooking(bookingId, {
    action: 'START_REVIEW',
  });
  expectStatus(reviewRes, 200, 'driveBookingToConfirmed:START_REVIEW');

  const approveRes = await opts.partnerClient.transitionBooking(bookingId, {
    action: 'APPROVE',
  });
  expectStatus(approveRes, 200, 'driveBookingToConfirmed:APPROVE');

  const signRes = await opts.plannerClient.signContract(bookingId);
  expectStatus(signRes, [200, 201], 'driveBookingToConfirmed:signContract');

  const payRes = await opts.plannerClient.payBooking(bookingId, {
    method: opts.method ?? 'CARD',
    paymentType: opts.paymentType ?? 'DEPOSIT',
    idempotencyKey: opts.idempotencyKey ?? uniqueTag('idem'),
  });
  expectStatus(payRes, [200, 201], 'driveBookingToConfirmed:payBooking');

  const finalRes = await opts.plannerClient.getBooking(bookingId);
  expectStatus(finalRes, 200, 'driveBookingToConfirmed:getBooking');

  return {
    bookingId,
    booking: extractBooking(finalRes.body),
    queueNumber,
    contract: (signRes.body.contract ?? signRes.body) as Record<
      string,
      unknown
    >,
    payment: (payRes.body.payment ?? payRes.body) as Record<string, unknown>,
  };
}

export { MAINTENANCE_KEY };
