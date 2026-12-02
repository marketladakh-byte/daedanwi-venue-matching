import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Calendar,
  CalendarPlus,
  Download,
  FileCheck2,
  GanttChart,
  MapPin,
  ShieldAlert,
  Users,
} from 'lucide-react';
import {
  ApiClientError,
  apiFetch,
  formatKrw,
  SEAT_TIER_LABELS,
  SLOT_LABELS,
  SLOT_SHORT_LABELS,
  SLOT_STATUS_LABELS,
  VENUE_TYPE_LABELS,
} from '../api/client';
import {
  BookingWizardModal,
  type AncillaryFeeOption,
} from '../components/booking/BookingWizardModal';
import { useAuth } from '../context/AuthContext';

interface VenueDetail {
  id: number;
  nameKo: string;
  nameEn: string;
  regionCode: string;
  regionNameKo: string;
  subRegion: string;
  roadAddress: string;
  detailAddress: string;
  venueType: string;
  genres: string[];
  description: string;
  totalSeats: number;
  seatTier: string;
  seatFloorBreakdown: Record<string, number>;
  hasAccessibleSeats: boolean;
  wheelchairSeats: number;
  stageType: string;
  stageWidthM: number;
  stageDepthM: number;
  stageHeightM: number;
  battenCount: number;
  loadingDockHeightM: number | null;
  loadingDockWidthM: number | null;
  hasFreightElevator: boolean | null;
  parkingCapacity: number | null;
  dressingRoomCount: number;
  dressingRoomCapacity: number;
  hasRehearsalRoom: boolean;
  rehearsalRoomDetail: string | null;
  hasLobby: boolean;
  equipment: Array<{ category: string; name: string; spec: string }>;
  hasEquipmentPdf: boolean;
  equipmentSpecPdfName: string | null;
  equipmentPdfUrl: string | null;
  allowLateNightWork: boolean;
  restrictions: {
    allowLateNightWork: boolean;
    noiseRestriction: string;
    allowFirePyro: boolean;
    allowConfetti: boolean;
    allowFoodBeverage: boolean;
    rentalPolicyText: string;
    paymentDeadlineBusinessDays: number;
    depositRatePct: number;
  };
  baseRates: Array<{ dayType: string; timeSlot: string; priceKrw: number }>;
  ancillaryFees: AncillaryFeeOption[];
  monthlyAvailableDays: number;
  viewCount: number;
}

interface SlotCell {
  status: 'AVAILABLE' | 'PENDING' | 'OCCUPIED';
  blockSource: string;
  blockTitle: string | null;
  queueCount: number;
}

interface AvailabilityDay {
  date: string;
  slots: Record<string, SlotCell>;
}

function getKstToday(): string {
  const now = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return now.toISOString().slice(0, 10);
}

function addDays(dateStr: string, offset: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

const SLOT_ORDER = ['MORNING', 'AFTERNOON', 'EVENING', 'LATE_NIGHT_SETUP', 'FULL_DAY'] as const;

function slotStatusClass(status: string, selected: boolean): string {
  const ring = selected ? ' ring-2 ring-indigo-600 ring-offset-1' : '';
  if (status === 'OCCUPIED') {
    return `bg-rose-100 text-rose-800 border-rose-200${ring}`;
  }
  if (status === 'PENDING') {
    return `bg-amber-100 text-amber-800 border-amber-200${ring}`;
  }
  return `bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100${ring}`;
}

export function VenueDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const navigate = useNavigate();

  const initialDateParam = searchParams.get('date');
  const initialMonthParam = searchParams.get('month');
  const resolveInitialDate = () => {
    if (initialDateParam && /^\d{4}-\d{2}-\d{2}$/.test(initialDateParam)) {
      return initialDateParam;
    }
    if (initialMonthParam && /^\d{4}-\d{2}$/.test(initialMonthParam)) {
      return `${initialMonthParam}-01`;
    }
    return getKstToday();
  };

  const [venue, setVenue] = useState<VenueDetail | null>(null);
  const [days, setDays] = useState<AvailabilityDay[]>([]);
  const [fromDate, setFromDate] = useState(resolveInitialDate);
  const [viewMode, setViewMode] = useState<'calendar' | 'timeline'>('calendar');
  const [selectedCell, setSelectedCell] = useState<{ date: string; slot: string } | null>(null);
  const [showBookingModal, setShowBookingModal] = useState(false);
  const [tourFeedback, setTourFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const toDate = addDays(fromDate, 13);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    setError(null);
    apiFetch<{ venue: VenueDetail }>(`/api/venues/${id}`)
      .then((res) => setVenue(res.venue))
      .catch((err) => setError(err instanceof ApiClientError ? err.message : '공연장 정보를 불러올 수 없습니다.'))
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => {
    if (!id) return;
    apiFetch<{ days: AvailabilityDay[] }>(
      `/api/venues/${id}/availability?from=${fromDate}&to=${toDate}`,
    )
      .then((res) => {
        setDays(res.days ?? []);
        if (!selectedCell && res.days?.length) {
          setSelectedCell({ date: res.days[0].date, slot: 'AFTERNOON' });
        }
      })
      .catch(() => setDays([]));
  }, [id, fromDate, toDate]);

  const handleAddToTour = async () => {
    if (!user) {
      navigate('/login');
      return;
    }
    if (!venue) return;
    const target = selectedCell ?? { date: fromDate, slot: 'AFTERNOON' };
    setTourFeedback(null);
    try {
      const plansRes = await apiFetch<{ plans: Array<{ id: number; title: string }> }>('/api/tour-plans');
      let planId = plansRes.plans?.[0]?.id;
      if (!planId) {
        const created = await apiFetch<{ plan: { id: number } }>('/api/tour-plans', {
          method: 'POST',
          body: JSON.stringify({ title: '내 전국 투어 플랜', description: '공연장 탐색에서 생성됨' }),
        });
        planId = created.plan.id;
      }
      await apiFetch(`/api/tour-plans/${planId}/stops`, {
        method: 'POST',
        body: JSON.stringify({
          venueId: venue.id,
          slotDate: target.date,
          timeSlot: target.slot,
        }),
      });
      setTourFeedback(`${target.date} (${SLOT_SHORT_LABELS[target.slot] ?? target.slot}) 일정이 투어 플래너에 추가되었습니다.`);
    } catch (err) {
      setTourFeedback(err instanceof ApiClientError ? err.message : '투어 플래너 추가 실패');
    }
  };

  if (loading) {
    return <div className="h-96 rounded-2xl bg-slate-200 animate-pulse" />;
  }

  if (error || !venue) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-white p-8 text-center space-y-3">
        <p className="text-rose-700 font-semibold">{error ?? '공연장을 찾을 수 없습니다.'}</p>
        <Link to="/" className="inline-block text-sm font-semibold text-indigo-600 underline">
          공연장 탐색으로 돌아가기
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-indigo-700"
        >
          <ArrowLeft className="h-4 w-4" />
          공연장 목록으로
        </Link>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="btn-add-to-tour"
            onClick={() => void handleAddToTour()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-600 bg-white px-3.5 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50"
          >
            <CalendarPlus className="h-4 w-4" />
            투어 플래너에 담기
          </button>
          <button
            type="button"
            data-testid="btn-apply-booking"
            onClick={() => {
              if (!user) {
                navigate('/login');
                return;
              }
              setShowBookingModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500"
          >
            <FileCheck2 className="h-4 w-4" />
            대관 신청하기
          </button>
        </div>
      </div>

      {tourFeedback && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-sm text-indigo-800 flex items-center justify-between gap-2">
          <span>{tourFeedback}</span>
          <Link to="/tour-planner" className="text-xs font-bold underline shrink-0">
            투어 플래너 이동 →
          </Link>
        </div>
      )}

      {/* Header Card */}
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-xs font-bold text-indigo-800">
                {venue.regionNameKo} · {venue.subRegion}
              </span>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">
                {VENUE_TYPE_LABELS[venue.venueType] ?? venue.venueType}
              </span>
              <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
                당월 {venue.monthlyAvailableDays}일 대관 가능
              </span>
            </div>
            <h1 className="text-2xl font-extrabold text-slate-900">{venue.nameKo}</h1>
            <p className="text-sm text-slate-500">{venue.nameEn}</p>
            <p className="mt-2 text-sm text-slate-700 flex items-center gap-1.5">
              <MapPin className="h-4 w-4 text-slate-400 shrink-0" />
              {venue.roadAddress} {venue.detailAddress}
            </p>
          </div>
          <div className="text-right">
            <div className="text-xs text-slate-500">누적 조회수</div>
            <div className="text-xl font-extrabold text-slate-900">
              {venue.viewCount.toLocaleString('ko-KR')}
            </div>
          </div>
        </div>
        {venue.description && (
          <p className="mt-4 text-sm text-slate-600 leading-relaxed">{venue.description}</p>
        )}
      </div>

      {/* Real-time Availability Section: Calendar <-> Horizontal-Scroll Timeline */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">실시간 가용 일정 (캘린더 / 타임라인)</h2>
            <p className="text-xs text-slate-500">
              원하는 날짜·시간대 셀을 선택한 뒤 투어 플래너에 담거나 대관 신청을 진행하세요.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
            />
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
              <button
                type="button"
                data-testid="view-toggle-calendar"
                onClick={() => setViewMode('calendar')}
                className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs font-semibold ${
                  viewMode === 'calendar' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600'
                }`}
              >
                <Calendar className="h-3.5 w-3.5" />
                캘린더
              </button>
              <button
                type="button"
                data-testid="view-toggle-timeline"
                onClick={() => setViewMode('timeline')}
                className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs font-semibold ${
                  viewMode === 'timeline' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600'
                }`}
              >
                <GanttChart className="h-3.5 w-3.5" />
                타임라인
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-3 text-xs">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded bg-emerald-200 border border-emerald-400" />
            가능 (AVAILABLE)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded bg-amber-200 border border-amber-400" />
            대기/가예약 (PENDING)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-3 w-3 rounded bg-rose-200 border border-rose-400" />
            점유/확정 (OCCUPIED)
          </span>
        </div>

        {viewMode === 'calendar' ? (
          <div
            data-testid="availability-calendar"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
          >
            {days.map((day) => (
              <div
                key={day.date}
                className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2"
              >
                <div className="text-xs font-bold text-slate-800">{day.date}</div>
                <div className="grid grid-cols-1 gap-1.5">
                  {SLOT_ORDER.map((slot) => {
                    const cell = day.slots[slot];
                    if (!cell) return null;
                    const isSelected =
                      selectedCell?.date === day.date && selectedCell?.slot === slot;
                    return (
                      <button
                        key={slot}
                        type="button"
                        data-testid={`slot-cell-${day.date}-${slot}`}
                        onClick={() => setSelectedCell({ date: day.date, slot })}
                        className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs font-medium text-left transition-all ${slotStatusClass(
                          cell.status,
                          isSelected,
                        )}`}
                      >
                        <span>{SLOT_SHORT_LABELS[slot]}</span>
                        <span className="text-[11px] font-bold">
                          {SLOT_STATUS_LABELS[cell.status]}
                          {cell.queueCount > 0 ? ` (${cell.queueCount})` : ''}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div
            data-testid="availability-timeline"
            className="w-full overflow-x-auto rounded-xl border border-slate-200"
          >
            <table className="min-w-[780px] w-full border-collapse text-xs">
              <thead>
                <tr className="bg-slate-100 text-slate-700">
                  <th className="sticky left-0 z-10 bg-slate-100 px-3 py-2 text-left font-bold border-b border-r border-slate-200 w-28">
                    시간대
                  </th>
                  {days.map((d) => (
                    <th
                      key={d.date}
                      className="px-2 py-2 text-center font-semibold border-b border-slate-200 whitespace-nowrap"
                    >
                      {d.date.slice(5)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {SLOT_ORDER.map((slot) => (
                  <tr key={slot} className="border-b border-slate-100">
                    <td className="sticky left-0 z-10 bg-white px-3 py-2 font-semibold text-slate-800 border-r border-slate-200 whitespace-nowrap">
                      {SLOT_SHORT_LABELS[slot]}
                    </td>
                    {days.map((d) => {
                      const cell = d.slots[slot];
                      if (!cell) return <td key={d.date} />;
                      const isSelected =
                        selectedCell?.date === d.date && selectedCell?.slot === slot;
                      return (
                        <td key={d.date} className="p-1 text-center">
                          <button
                            type="button"
                            data-testid={`slot-cell-${d.date}-${slot}`}
                            onClick={() => setSelectedCell({ date: d.date, slot })}
                            className={`w-full rounded-md border px-2 py-1.5 text-[11px] font-semibold whitespace-nowrap ${slotStatusClass(
                              cell.status,
                              isSelected,
                            )}`}
                          >
                            {SLOT_STATUS_LABELS[cell.status]}
                            {cell.queueCount > 0 ? `(${cell.queueCount})` : ''}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Specs, Equipment, Pricing & Restrictions Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
            <Users className="h-4 w-4 text-indigo-600" />
            시설 규격 및 부대시설 (별첨 1)
          </h2>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs text-slate-500">총 객석 수 / 규모</dt>
              <dd className="font-bold text-slate-900">
                {venue.totalSeats.toLocaleString('ko-KR')}석 ({SEAT_TIER_LABELS[venue.seatTier]})
              </dd>
              {venue.seatFloorBreakdown && Object.keys(venue.seatFloorBreakdown).length > 0 && (
                <dd className="text-[11px] text-slate-600 mt-1">
                  {Object.entries(venue.seatFloorBreakdown)
                    .map(([floor, cnt]) => `${floor}: ${cnt.toLocaleString('ko-KR')}석`)
                    .join(' · ')}
                </dd>
              )}
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs text-slate-500">장애인·휠체어석</dt>
              <dd className="font-bold text-slate-900">
                {venue.hasAccessibleSeats ? `${venue.wheelchairSeats}석 보유` : '미보유'}
              </dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs text-slate-500">무대 규격 (W×D×H)</dt>
              <dd className="font-bold text-slate-900">
                {venue.stageWidthM}m × {venue.stageDepthM}m × {venue.stageHeightM}m
              </dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs text-slate-500">무대 형식 / 바튼 수</dt>
              <dd className="font-bold text-slate-900">
                {venue.stageType} / {venue.battenCount}개
              </dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs text-slate-500">분장실</dt>
              <dd className="font-bold text-slate-900">
                {venue.dressingRoomCount}실 (수용 {venue.dressingRoomCapacity}명)
              </dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs text-slate-500">연습실 / 로비</dt>
              <dd className="font-bold text-slate-900">
                연습실 {venue.hasRehearsalRoom ? '유' : '무'} · 로비 {venue.hasLobby ? '유' : '무'}
              </dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs text-slate-500">반입구 / 화물엘리베이터</dt>
              <dd className="font-bold text-slate-900">
                {venue.loadingDockHeightM
                  ? `H ${venue.loadingDockHeightM}m × W ${venue.loadingDockWidthM ?? '-'}m`
                  : '정보 미등록'}
              </dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-3">
              <dt className="text-xs text-slate-500">주차 가능 대수</dt>
              <dd className="font-bold text-slate-900">
                {venue.parkingCapacity !== null ? `${venue.parkingCapacity}대` : '정보 미등록'}
              </dd>
            </div>
          </dl>

          {/* Equipment list & PDF */}
          <div className="pt-2 border-t border-slate-100 space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-800">음향 · 조명 · 영상 장비</h3>
              {venue.hasEquipmentPdf && venue.equipmentPdfUrl && (
                <a
                  href={venue.equipmentPdfUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-700"
                >
                  <Download className="h-3.5 w-3.5" />
                  장비 현황서 PDF
                </a>
              )}
            </div>
            {venue.equipment.length === 0 ? (
              <p className="text-xs text-slate-500">등록된 상세 장비 목록이 없습니다.</p>
            ) : (
              <ul className="space-y-1 text-xs text-slate-700">
                {venue.equipment.map((eq, idx) => (
                  <li key={idx} className="rounded bg-slate-50 px-2.5 py-1.5">
                    <span className="font-bold text-indigo-700 mr-1.5">[{eq.category}]</span>
                    <span className="font-semibold">{eq.name}</span>
                    {eq.spec && eq.spec !== eq.name ? ` — ${eq.spec}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
          <h2 className="text-base font-bold text-slate-900">대관료 단가표 및 제한 사항</h2>

          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-slate-100 text-slate-700">
                  <th className="p-2 text-left border-b border-slate-200">시간대</th>
                  <th className="p-2 text-right border-b border-slate-200">평일</th>
                  <th className="p-2 text-right border-b border-slate-200">주말/공휴일</th>
                </tr>
              </thead>
              <tbody>
                {SLOT_ORDER.map((slot) => {
                  const wd = venue.baseRates.find(
                    (r) => r.dayType === 'WEEKDAY' && r.timeSlot === slot,
                  );
                  const we = venue.baseRates.find(
                    (r) => r.dayType === 'WEEKEND' && r.timeSlot === slot,
                  );
                  return (
                    <tr key={slot} className="border-b border-slate-100">
                      <td className="p-2 font-medium text-slate-800">{SLOT_LABELS[slot]}</td>
                      <td className="p-2 text-right font-semibold text-slate-900">
                        {wd ? formatKrw(wd.priceKrw) : '-'}
                      </td>
                      <td className="p-2 text-right font-semibold text-indigo-700">
                        {we ? formatKrw(we.priceKrw) : '-'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {venue.ancillaryFees.length > 0 && (
            <div>
              <h3 className="text-xs font-bold text-slate-700 mb-1.5">부대설비 사용료</h3>
              <div className="space-y-1">
                {venue.ancillaryFees.map((f) => (
                  <div
                    key={f.id}
                    className="flex items-center justify-between rounded bg-slate-50 px-3 py-1.5 text-xs"
                  >
                    <span>{f.itemName}</span>
                    <span className="font-semibold text-slate-900">
                      {formatKrw(f.unitPriceKrw)} ({f.unitType})
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
              <ShieldAlert className="h-4 w-4" />
              대관 제한 사항 및 결제 규정
            </div>
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              <span
                className={`rounded-full px-2.5 py-0.5 font-semibold ${
                  venue.restrictions.allowLateNightWork
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-rose-100 text-rose-800'
                }`}
              >
                심야 작업: {venue.restrictions.allowLateNightWork ? '허용' : '불가'}
              </span>
              <span className="rounded-full bg-white border border-amber-200 px-2.5 py-0.5 font-semibold text-slate-700">
                화기/특수효과: {venue.restrictions.allowFirePyro ? '허용' : '금지'}
              </span>
              <span className="rounded-full bg-white border border-amber-200 px-2.5 py-0.5 font-semibold text-slate-700">
                꽃가루: {venue.restrictions.allowConfetti ? '허용' : '금지'}
              </span>
              <span className="rounded-full bg-white border border-amber-200 px-2.5 py-0.5 font-semibold text-slate-700">
                음식물 반입: {venue.restrictions.allowFoodBeverage ? '허용' : '금지'}
              </span>
            </div>
            {venue.restrictions.noiseRestriction && (
              <p className="text-xs text-amber-900">소음 기준: {venue.restrictions.noiseRestriction}</p>
            )}
            <p className="text-xs text-slate-700">
              승인 후 <strong>{venue.restrictions.paymentDeadlineBusinessDays}영업일</strong> 이내 계약서 전자서명 및 보증금({venue.restrictions.depositRatePct}%) 결제 필수.
            </p>
          </div>
        </div>
      </div>

      {showBookingModal && (
        <BookingWizardModal
          venueId={venue.id}
          venueNameKo={venue.nameKo}
          totalSeats={venue.totalSeats}
          allowLateNightWork={venue.allowLateNightWork}
          initialDate={selectedCell?.date ?? fromDate}
          initialSlot={selectedCell?.slot ?? 'AFTERNOON'}
          ancillaryFees={venue.ancillaryFees}
          onClose={() => setShowBookingModal(false)}
        />
      )}
    </div>
  );
}
