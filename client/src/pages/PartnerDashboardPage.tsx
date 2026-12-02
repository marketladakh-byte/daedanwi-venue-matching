import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Building2,
  CalendarOff,
  CheckCircle,
  ClipboardList,
  Plus,
} from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ApiClientError,
  apiFetch,
  BOOKING_STATUS_LABELS,
  formatKrw,
  SLOT_SHORT_LABELS,
} from '../api/client';

interface PartnerVenue {
  id: number;
  nameKo: string;
  nameEn: string;
  regionNameKo: string;
  subRegion: string;
  totalSeats: number;
  seatTier: string;
  approvalStatus: string;
}

interface PartnerBooking {
  id: number;
  applicationNo: string;
  venueNameKo: string;
  plannerName: string;
  plannerOrg: string;
  performanceTitle: string;
  status: string;
  queueNumber: number;
  totalFeeKrw: number;
  slots: Array<{ slotDate: string; timeSlot: string }>;
}

interface PartnerAnalytics {
  occupancy: {
    totalPct: number;
    externalRentalPct: number;
    houseEventPct: number;
    occupiedSlots: number;
    totalSlots: number;
  };
  peerViews: {
    venueDaily: Array<{ date: string; viewCount: number }>;
    regionalAvgDaily: Array<{ date: string; avgViewCount: number }>;
    peerCount: number;
    insufficientPeers: boolean;
  };
  revenue: {
    baseFeeKrw: number;
    ancillaryFeeKrw: number;
    vatKrw: number;
    totalKrw: number;
  };
}

export function PartnerDashboardPage() {
  const [venues, setVenues] = useState<PartnerVenue[]>([]);
  const [bookings, setBookings] = useState<PartnerBooking[]>([]);
  const [selectedVenueId, setSelectedVenueId] = useState<string>('');
  const [analytics, setAnalytics] = useState<PartnerAnalytics | null>(null);

  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Schedule blocker form
  const [blockDate, setBlockDate] = useState(() => {
    const d = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 10);
  });
  const [blockSlot, setBlockSlot] = useState('MORNING');
  const [blockType, setBlockType] = useState<'HOUSE_EVENT' | 'MAINTENANCE' | 'OPEN'>('HOUSE_EVENT');
  const [blockTitle, setBlockTitle] = useState('자체 기획공연');

  // Review reason/conditions input per booking
  const [actionInput, setActionInput] = useState<Record<number, string>>({});

  // Appendix 1 Venue Registration Form
  const [nameKo, setNameKo] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [regionCode, setRegionCode] = useState('CHUNGCHEONG');
  const [sido, setSido] = useState('충청북도');
  const [sigungu, setSigungu] = useState('청주시');
  const [roadAddress, setRoadAddress] = useState('충청북도 청주시 서원구 흥덕로 69');
  const [totalSeats, setTotalSeats] = useState(500);
  const [stageWidthM, setStageWidthM] = useState(14);
  const [stageDepthM, setStageDepthM] = useState(12);
  const [stageHeightM, setStageHeightM] = useState(16);
  const [allowLateNightWork, setAllowLateNightWork] = useState(true);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const [vRes, bRes] = await Promise.all([
        apiFetch<{ venues: PartnerVenue[] }>('/api/partner/venues'),
        apiFetch<{ items: PartnerBooking[] }>('/api/bookings'),
      ]);
      const vList = vRes.venues ?? [];
      setVenues(vList);
      setBookings(bRes.items ?? []);
      setSelectedVenueId((prev) =>
        prev && vList.some((v) => String(v.id) === prev)
          ? prev
          : vList[0]
            ? String(vList[0].id)
            : '',
      );
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '파트너 데이터를 불러오지 못했습니다.');
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!selectedVenueId) {
      setAnalytics(null);
      return;
    }
    apiFetch<PartnerAnalytics>(`/api/partner/analytics?venueId=${selectedVenueId}`)
      .then(setAnalytics)
      .catch(() => setAnalytics(null));
  }, [selectedVenueId]);

  const handleScheduleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedVenueId) return;
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch<{ warning?: string | null }>(
        `/api/partner/venues/${selectedVenueId}/schedules`,
        {
          method: 'PUT',
          body: JSON.stringify({
            date: blockDate,
            timeSlot: blockSlot,
            blockType,
            title: blockTitle,
          }),
        },
      );
      setMessage(
        res.warning
          ? `일정이 업데이트되었습니다. (주의: ${res.warning})`
          : `공연장 일정(${blockDate} ${SLOT_SHORT_LABELS[blockSlot]})이 ${blockType} 상태로 업데이트되었습니다.`,
      );
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '일정 업데이트 실패');
    }
  };

  const handleReviewAction = async (bookingId: number, action: string) => {
    setError(null);
    setMessage(null);
    const note = (actionInput[bookingId] ?? '').trim();
    const body: Record<string, unknown> = { action };
    if (action === 'REQUEST_SUPPLEMENT' || action === 'REJECT') {
      body.reason = note || '서류 검토 결과 확인이 필요합니다.';
    } else if (action === 'CONDITIONAL_APPROVE') {
      body.conditions = note || '안전요원 추가 배치 조건';
    }
    try {
      await apiFetch(`/api/bookings/${bookingId}/transition`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setMessage(`대관 신청 #${bookingId}에 '${action}' 처리가 완료되었습니다.`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '심사 상태 변경 실패');
    }
  };

  const handleCreateVenue = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      await apiFetch('/api/partner/venues', {
        method: 'POST',
        body: JSON.stringify({
          nameKo,
          nameEn: nameEn || `${nameKo} Hall`,
          regionCode,
          sido,
          sigungu,
          roadAddress,
          venueType: 'PRIVATE',
          genres: ['CONCERT', 'THEATER'],
          totalSeats: Number(totalSeats),
          hasAccessibleSeats: true,
          wheelchairSeats: Math.min(4, Number(totalSeats)),
          stageType: 'PROSCENIUM',
          stageWidthM: Number(stageWidthM),
          stageDepthM: Number(stageDepthM),
          stageHeightM: Number(stageHeightM),
          battenCount: 20,
          dressingRoomCount: 4,
          dressingRoomCapacity: 20,
          hasRehearsalRoom: true,
          hasLobby: true,
          baseRates: [
            { dayType: 'WEEKDAY', timeSlot: 'MORNING', priceKrw: 300_000 },
            { dayType: 'WEEKDAY', timeSlot: 'AFTERNOON', priceKrw: 500_000 },
            { dayType: 'WEEKDAY', timeSlot: 'EVENING', priceKrw: 700_000 },
            { dayType: 'WEEKDAY', timeSlot: 'FULL_DAY', priceKrw: 1_350_000 },
            { dayType: 'WEEKEND', timeSlot: 'MORNING', priceKrw: 450_000 },
            { dayType: 'WEEKEND', timeSlot: 'AFTERNOON', priceKrw: 750_000 },
            { dayType: 'WEEKEND', timeSlot: 'EVENING', priceKrw: 1_000_000 },
            { dayType: 'WEEKEND', timeSlot: 'FULL_DAY', priceKrw: 2_000_000 },
          ],
          ancillaryFees: [
            {
              category: 'HVAC',
              itemName: '냉난방비',
              unitType: 'PER_SESSION',
              unitPriceKrw: 100_000,
              isRequired: false,
            },
          ],
          restrictions: {
            allowLateNightWork,
            noiseRestriction: '22시 이후 75dB 이하',
            allowFirePyro: false,
            allowConfetti: false,
            allowFoodBeverage: false,
            rentalPolicyText: '승인 후 3영업일 이내 계약 및 결제 필수',
          },
        }),
      });
      setNameKo('');
      setNameEn('');
      setMessage('신규 공연장이 등록되어 관리자 승인 대기열에 접수되었습니다.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '공연장 등록 실패');
    }
  };

  const chartData =
    analytics?.peerViews.venueDaily.map((d, idx) => ({
      date: d.date.slice(5),
      myViews: d.viewCount,
      regionalAvg: analytics.peerViews.regionalAvgDaily[idx]?.avgViewCount ?? 0,
    })) ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900">공연장 운영자(파트너) 포털</h1>
        <p className="text-sm text-slate-600">
          보유 공연장 관리, 자체 기획공연 일정 차단, 접수 순번(FIFO) 대관 심사 및 운영 통계를 관리합니다.
        </p>
      </div>

      {message && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {message}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}

      {/* 1. Analytics Dashboard */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
            <BarChart3 className="h-5 w-5 text-indigo-600" />
            공연장 가동률 · 권역 평균 조회수 · 정산 통계
          </h2>
          <select
            value={selectedVenueId}
            onChange={(e) => setSelectedVenueId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold"
          >
            {venues.map((v) => (
              <option key={v.id} value={v.id}>
                {v.nameKo} ({v.approvalStatus})
              </option>
            ))}
          </select>
        </div>

        {analytics && (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-xl bg-slate-50 p-3.5">
                <div className="text-xs text-slate-500">전체 가동률</div>
                <div className="text-xl font-extrabold text-slate-900">
                  {analytics.occupancy.totalPct}%
                </div>
                <div className="text-[11px] text-slate-500">
                  외부 {analytics.occupancy.externalRentalPct}% · 자체 {analytics.occupancy.houseEventPct}%
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 p-3.5">
                <div className="text-xs text-slate-500">기본 대관료 매출</div>
                <div className="text-xl font-extrabold text-indigo-700">
                  {formatKrw(analytics.revenue.baseFeeKrw)}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 p-3.5">
                <div className="text-xs text-slate-500">부대설비 매출</div>
                <div className="text-xl font-extrabold text-emerald-700">
                  {formatKrw(analytics.revenue.ancillaryFeeKrw)}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 p-3.5">
                <div className="text-xs text-slate-500">누적 정산 합계</div>
                <div className="text-xl font-extrabold text-slate-900">
                  {formatKrw(analytics.revenue.totalKrw)}
                </div>
              </div>
            </div>

            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData.slice(-14)}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="date" fontSize={11} />
                  <YAxis fontSize={11} />
                  <Tooltip />
                  <Legend />
                  <Line type="monotone" dataKey="myViews" name="내 공연장 조회수" stroke="#4f46e5" strokeWidth={2} />
                  <Line
                    type="monotone"
                    dataKey="regionalAvg"
                    name={`동일 권역 평균 (비교군 ${analytics.peerViews.peerCount}곳)`}
                    stroke="#10b981"
                    strokeWidth={2}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </>
        )}
      </div>

      {/* 2. FIFO Review Queue */}
      <div
        data-testid="partner-review-queue"
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3"
      >
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
          <ClipboardList className="h-5 w-5 text-indigo-600" />
          대관 심사 큐 (접수 순번 FIFO 정렬 · {bookings.length}건)
        </h2>

        {bookings.length === 0 ? (
          <p className="text-xs text-slate-500">접수된 대관 신청이 없습니다.</p>
        ) : (
          <div className="space-y-3">
            {bookings.map((b) => (
              <div
                key={b.id}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span
                      data-testid="booking-queue-badge"
                      className="rounded bg-slate-900 px-2 py-0.5 text-[11px] font-bold text-white mr-2"
                    >
                      순번 #{b.queueNumber}
                    </span>
                    <span
                      data-testid="booking-status-badge"
                      className="rounded bg-indigo-100 px-2 py-0.5 text-[11px] font-bold text-indigo-800 mr-2"
                    >
                      {BOOKING_STATUS_LABELS[b.status] ?? b.status}
                    </span>
                    <strong className="text-sm text-slate-900">{b.performanceTitle}</strong>
                    <span className="text-xs text-slate-500 ml-2">
                      ({b.venueNameKo} · {b.plannerOrg || b.plannerName})
                    </span>
                  </div>
                  <div className="text-xs font-bold text-slate-800">{formatKrw(b.totalFeeKrw)}</div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={actionInput[b.id] ?? ''}
                    onChange={(e) =>
                      setActionInput((prev) => ({ ...prev, [b.id]: e.target.value }))
                    }
                    placeholder="보완 사유 / 조건부 승인 조건 / 반려 사유 입력"
                    className="flex-1 min-w-[200px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                  {b.status === 'SUBMITTED' && (
                    <button
                      type="button"
                      onClick={() => void handleReviewAction(b.id, 'START_REVIEW')}
                      className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      심사 시작
                    </button>
                  )}
                  {b.status === 'UNDER_REVIEW' && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleReviewAction(b.id, 'REQUEST_SUPPLEMENT')}
                        className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white"
                      >
                        보완 요청
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleReviewAction(b.id, 'CONDITIONAL_APPROVE')}
                        className="rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-semibold text-white"
                      >
                        조건부 승인
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleReviewAction(b.id, 'APPROVE')}
                        className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white"
                      >
                        최종 승인
                      </button>
                    </>
                  )}
                  {['UNDER_REVIEW', 'SUPPLEMENT_REQUESTED', 'CONDITIONALLY_APPROVED'].includes(
                    b.status,
                  ) && (
                    <button
                      type="button"
                      onClick={() => void handleReviewAction(b.id, 'REJECT')}
                      className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      반려
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Schedule & House Event Blocker */}
      <form
        data-testid="partner-schedule-blocker"
        onSubmit={(e) => void handleScheduleUpdate(e)}
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3"
      >
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
          <CalendarOff className="h-5 w-5 text-indigo-600" />
          공연장 가용 일정 및 자체 기획공연 관리
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-6 gap-2.5">
          <select
            aria-label="공연장 선택"
            value={selectedVenueId}
            onChange={(e) => setSelectedVenueId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold"
          >
            {venues.map((v) => (
              <option key={v.id} value={v.id}>
                {v.nameKo}
              </option>
            ))}
          </select>
          <input
            type="date"
            value={blockDate}
            onChange={(e) => setBlockDate(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
          />
          <select
            value={blockSlot}
            onChange={(e) => setBlockSlot(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          >
            <option value="MORNING">오전</option>
            <option value="AFTERNOON">오후</option>
            <option value="EVENING">야간</option>
            <option value="FULL_DAY">전일</option>
          </select>
          <select
            value={blockType}
            onChange={(e) => setBlockType(e.target.value as 'HOUSE_EVENT' | 'MAINTENANCE' | 'OPEN')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          >
            <option value="HOUSE_EVENT">자체 기획공연 (차단)</option>
            <option value="MAINTENANCE">시설 점검 (차단)</option>
            <option value="OPEN">대관 가능 오픈</option>
          </select>
          <input
            type="text"
            value={blockTitle}
            onChange={(e) => setBlockTitle(e.target.value)}
            placeholder="일정 제목"
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
          />
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-700"
          >
            <CheckCircle className="h-3.5 w-3.5" />
            일정 저장
          </button>
        </div>
      </form>

      {/* 4. Appendix 1 Venue Registration Form */}
      <form
        data-testid="partner-venue-form"
        onSubmit={(e) => void handleCreateVenue(e)}
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3"
      >
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
          <Building2 className="h-5 w-5 text-indigo-600" />
          신규 공연장 등록 (별첨 1 표준 스펙)
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <input
            type="text"
            required
            value={nameKo}
            onChange={(e) => setNameKo(e.target.value)}
            placeholder="공연장 국문명 (필수)"
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
          />
          <input
            type="text"
            value={nameEn}
            onChange={(e) => setNameEn(e.target.value)}
            placeholder="공연장 영문명"
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
          />
          <select
            value={regionCode}
            onChange={(e) => setRegionCode(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          >
            <option value="CAPITAL">수도권</option>
            <option value="CHUNGCHEONG">충청권</option>
            <option value="HONAM">호남권</option>
            <option value="YEONGNAM">영남권</option>
            <option value="GANGWON_JEJU">강원/제주권</option>
          </select>
          <input
            type="text"
            required
            value={sido}
            onChange={(e) => setSido(e.target.value)}
            placeholder="시/도 (예: 충청북도)"
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
          />
          <input
            type="text"
            required
            value={sigungu}
            onChange={(e) => setSigungu(e.target.value)}
            placeholder="시/군/구 (예: 청주시)"
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
          />
          <input
            type="text"
            required
            value={roadAddress}
            onChange={(e) => setRoadAddress(e.target.value)}
            placeholder="도로명 주소"
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
          />
          <input
            type="number"
            required
            min={1}
            value={totalSeats}
            onChange={(e) => setTotalSeats(Number(e.target.value))}
            placeholder="총 객석 수"
            className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
          />
          <div className="flex gap-1.5">
            <input
              type="number"
              required
              min={1}
              value={stageWidthM}
              onChange={(e) => setStageWidthM(Number(e.target.value))}
              placeholder="폭(m)"
              className="w-1/3 rounded-lg border border-slate-300 px-2 py-2 text-xs"
            />
            <input
              type="number"
              required
              min={1}
              value={stageDepthM}
              onChange={(e) => setStageDepthM(Number(e.target.value))}
              placeholder="깊이(m)"
              className="w-1/3 rounded-lg border border-slate-300 px-2 py-2 text-xs"
            />
            <input
              type="number"
              required
              min={1}
              value={stageHeightM}
              onChange={(e) => setStageHeightM(Number(e.target.value))}
              placeholder="높이(m)"
              className="w-1/3 rounded-lg border border-slate-300 px-2 py-2 text-xs"
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-700 px-2">
            <input
              type="checkbox"
              checked={allowLateNightWork}
              onChange={(e) => setAllowLateNightWork(e.target.checked)}
            />
            심야 셋업 작업 허용
          </label>
        </div>
        <button
          type="submit"
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
        >
          <Plus className="h-4 w-4" />
          공연장 입점 등록 요청
        </button>
      </form>
    </div>
  );
}
