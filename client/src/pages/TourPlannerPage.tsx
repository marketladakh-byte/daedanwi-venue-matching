import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Plus, Trash2, XCircle } from 'lucide-react';
import {
  ApiClientError,
  apiFetch,
  formatKrw,
  SLOT_SHORT_LABELS,
  SLOT_STATUS_LABELS,
} from '../api/client';

interface TourPlanSummary {
  id: number;
  title: string;
  description: string;
  stops?: Array<{ id: number; venueNameKo: string; slotDate: string; timeSlot: string }>;
}

interface CompareResponse {
  plan: TourPlanSummary;
  stops: Array<{
    id: number;
    venueId: number;
    venueNameKo: string;
    regionNameKo: string;
    slotDate: string;
    timeSlot: string;
    currentStatus: string;
    estimatedPriceKrw: number;
  }>;
  venues: Array<{ id: number; nameKo: string; regionNameKo: string }>;
  dates: string[];
  grid: Array<{
    venueId: number;
    venueNameKo: string;
    regionNameKo: string;
    days: Record<string, Record<string, { status: string; queueCount: number }>>;
  }>;
  conflicts: Array<{ slotDate: string; message: string }>;
  unavailableStops: Array<{
    stopId: number;
    venueNameKo: string;
    slotDate: string;
    timeSlot: string;
    reason: string;
  }>;
  estimatedTotalKrw: number;
}

interface VenueOption {
  id: number;
  nameKo: string;
  regionNameKo: string;
}

export function TourPlannerPage() {
  const [plans, setPlans] = useState<TourPlanSummary[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState<number | null>(null);
  const [comparison, setComparison] = useState<CompareResponse | null>(null);
  const [venues, setVenues] = useState<VenueOption[]>([]);

  const [newTitle, setNewTitle] = useState('');
  const [addVenueId, setAddVenueId] = useState('');
  const [addDate, setAddDate] = useState(() => {
    const d = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 10);
  });
  const [addSlot, setAddSlot] = useState('AFTERNOON');
  const [error, setError] = useState<string | null>(null);

  const loadPlans = useCallback(async () => {
    const res = await apiFetch<{ plans: TourPlanSummary[] }>('/api/tour-plans');
    const list = res.plans ?? [];
    setPlans(list);
    setSelectedPlanId((prev) => (prev && list.some((p) => p.id === prev) ? prev : (list[0]?.id ?? null)));
  }, []);

  const loadComparison = useCallback(async (planId: number) => {
    const data = await apiFetch<CompareResponse>(`/api/tour-plans/${planId}/compare`);
    setComparison(data);
  }, []);

  useEffect(() => {
    void loadPlans();
    void apiFetch<{ items: VenueOption[] }>('/api/venues?limit=50').then((res) => {
      const items = res.items ?? [];
      setVenues(items);
      if (items.length > 0) setAddVenueId(String(items[0].id));
    });
  }, [loadPlans]);

  useEffect(() => {
    if (selectedPlanId) {
      void loadComparison(selectedPlanId);
    } else {
      setComparison(null);
    }
  }, [selectedPlanId, loadComparison]);

  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setError(null);
    try {
      const res = await apiFetch<{ plan: TourPlanSummary }>('/api/tour-plans', {
        method: 'POST',
        body: JSON.stringify({ title: newTitle.trim() }),
      });
      setNewTitle('');
      await loadPlans();
      setSelectedPlanId(res.plan.id);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '투어 플랜 생성 실패');
    }
  };

  const handleAddStop = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPlanId || !addVenueId) return;
    setError(null);
    try {
      await apiFetch(`/api/tour-plans/${selectedPlanId}/stops`, {
        method: 'POST',
        body: JSON.stringify({
          venueId: Number(addVenueId),
          slotDate: addDate,
          timeSlot: addSlot,
        }),
      });
      await loadComparison(selectedPlanId);
      await loadPlans();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '투어 일정 추가 실패');
    }
  };

  const handleRemoveStop = async (stopId: number) => {
    if (!selectedPlanId) return;
    await apiFetch(`/api/tour-plans/${selectedPlanId}/stops/${stopId}`, { method: 'DELETE' });
    await loadComparison(selectedPlanId);
    await loadPlans();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900">전국 투어 플래너</h1>
        <p className="text-sm text-slate-600">
          다수 권역의 공연장 일정을 한 화면에 담아 실시간 가용 상태, 날짜 충돌, 예상 비용을 비교하세요.
        </p>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4 space-y-4">
          <form
            onSubmit={(e) => void handleCreatePlan(e)}
            className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm flex gap-2"
          >
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="새 투어 플랜 이름..."
              className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-500 shrink-0"
            >
              <Plus className="h-4 w-4" />
              생성
            </button>
          </form>

          <div
            data-testid="tour-plan-list"
            className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-2"
          >
            <h2 className="text-sm font-bold text-slate-800 mb-2">내 투어 플랜 목록</h2>
            {plans.length === 0 ? (
              <p className="text-xs text-slate-500">생성된 투어 플랜이 없습니다.</p>
            ) : (
              plans.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedPlanId(p.id)}
                  className={`w-full text-left rounded-xl border px-3.5 py-2.5 transition-colors ${
                    selectedPlanId === p.id
                      ? 'border-indigo-500 bg-indigo-50'
                      : 'border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <div className="text-sm font-bold text-slate-900">{p.title}</div>
                  <div className="text-xs text-slate-500">
                    등록 일정 {p.stops?.length ?? 0}건
                  </div>
                </button>
              ))
            )}
          </div>
        </div>

        <div className="lg:col-span-8 space-y-4">
          {selectedPlanId && comparison ? (
            <>
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">{comparison.plan.title}</h2>
                    <p className="text-xs text-slate-500">
                      총 {comparison.stops.length}개 일정 · 예상 대관료 합계 (VAT 포함)
                    </p>
                  </div>
                  <div className="text-xl font-extrabold text-indigo-700">
                    {formatKrw(comparison.estimatedTotalKrw)}
                  </div>
                </div>

                {/* Add Stop Form */}
                <form
                  onSubmit={(e) => void handleAddStop(e)}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-2 border-t border-slate-100"
                >
                  <select
                    value={addVenueId}
                    onChange={(e) => setAddVenueId(e.target.value)}
                    className="sm:col-span-5 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                  >
                    {venues.map((v) => (
                      <option key={v.id} value={v.id}>
                        [{v.regionNameKo}] {v.nameKo}
                      </option>
                    ))}
                  </select>
                  <input
                    type="date"
                    value={addDate}
                    onChange={(e) => setAddDate(e.target.value)}
                    className="sm:col-span-3 rounded-lg border border-slate-300 px-2.5 py-2 text-xs"
                  />
                  <select
                    value={addSlot}
                    onChange={(e) => setAddSlot(e.target.value)}
                    className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                  >
                    <option value="MORNING">오전</option>
                    <option value="AFTERNOON">오후</option>
                    <option value="EVENING">야간</option>
                    <option value="FULL_DAY">전일</option>
                  </select>
                  <button
                    type="submit"
                    className="sm:col-span-2 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-700"
                  >
                    일정 추가
                  </button>
                </form>

                {/* Conflict Warnings */}
                {comparison.conflicts.length > 0 && (
                  <div
                    data-testid="tour-conflict-banner"
                    className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-1"
                  >
                    <div className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
                      <AlertTriangle className="h-4 w-4" />
                      일정 중복 충돌 감지 ({comparison.conflicts.length}건)
                    </div>
                    {comparison.conflicts.map((c, i) => (
                      <p key={i} className="text-xs text-amber-800">
                        • {c.message}
                      </p>
                    ))}
                  </div>
                )}

                {/* Stale / Unavailable Stop Alerts */}
                {comparison.unavailableStops.length > 0 && (
                  <div
                    data-testid="tour-stale-alert"
                    className="rounded-xl border border-rose-300 bg-rose-50 p-3 space-y-1"
                  >
                    <div className="flex items-center gap-1.5 text-xs font-bold text-rose-900">
                      <XCircle className="h-4 w-4" />
                      실시간 예약 불가(점유/차단) 알림 ({comparison.unavailableStops.length}건)
                    </div>
                    {comparison.unavailableStops.map((u) => (
                      <p key={u.stopId} className="text-xs text-rose-800">
                        • {u.slotDate} {u.venueNameKo} ({SLOT_SHORT_LABELS[u.timeSlot]}): {u.reason}
                      </p>
                    ))}
                  </div>
                )}

                {/* Comparison Grid */}
                <div data-testid="tour-comparison-grid" className="overflow-x-auto">
                  {comparison.stops.length === 0 ? (
                    <p className="text-xs text-slate-500 py-4 text-center">
                      위에서 공연장과 날짜를 선택해 투어 일정을 추가하세요.
                    </p>
                  ) : (
                    <table className="w-full min-w-[540px] border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-100 text-slate-700">
                          <th className="p-2.5 text-left">날짜</th>
                          <th className="p-2.5 text-left">권역 / 공연장</th>
                          <th className="p-2.5 text-center">시간대</th>
                          <th className="p-2.5 text-center">실시간 상태</th>
                          <th className="p-2.5 text-right">예상 비용</th>
                          <th className="p-2.5 text-right">작업</th>
                        </tr>
                      </thead>
                      <tbody>
                        {comparison.stops.map((stop) => (
                          <tr key={stop.id} className="border-b border-slate-100">
                            <td className="p-2.5 font-semibold text-slate-800">{stop.slotDate}</td>
                            <td className="p-2.5">
                              <span className="text-[11px] text-indigo-600 font-semibold mr-1.5">
                                [{stop.regionNameKo}]
                              </span>
                              <Link
                                to={`/venues/${stop.venueId}`}
                                className="font-bold text-slate-900 hover:underline"
                              >
                                {stop.venueNameKo}
                              </Link>
                            </td>
                            <td className="p-2.5 text-center">
                              {SLOT_SHORT_LABELS[stop.timeSlot] ?? stop.timeSlot}
                            </td>
                            <td className="p-2.5 text-center">
                              <span
                                className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-bold ${
                                  stop.currentStatus === 'OCCUPIED'
                                    ? 'bg-rose-100 text-rose-800'
                                    : stop.currentStatus === 'PENDING'
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-emerald-100 text-emerald-800'
                                }`}
                              >
                                {SLOT_STATUS_LABELS[stop.currentStatus] ?? stop.currentStatus}
                              </span>
                            </td>
                            <td className="p-2.5 text-right font-semibold">
                              {formatKrw(stop.estimatedPriceKrw)}
                            </td>
                            <td className="p-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => void handleRemoveStop(stop.id)}
                                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                aria-label="일정 삭제"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
              좌측에서 투어 플랜을 선택하거나 새로 생성하세요.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
