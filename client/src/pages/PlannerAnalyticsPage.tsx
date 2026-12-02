import { useEffect, useState } from 'react';
import { Download, FileSpreadsheet, FileText } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiFetch, BOOKING_STATUS_LABELS, formatKrw } from '../api/client';

interface PlannerAnalyticsData {
  byRegion: Array<{
    regionCode: string;
    regionNameKo: string;
    bookingCount: number;
    confirmedCount: number;
    totalPaidKrw: number;
  }>;
  activeBookings: Array<{
    id: number;
    applicationNo: string;
    venueNameKo: string;
    regionNameKo: string;
    performanceTitle: string;
    status: string;
    totalFeeKrw: number;
    paidKrw: number;
  }>;
  totalPaidKrw: number;
  settlements: Array<{
    id: number;
    applicationNo: string;
    performanceTitle: string;
    venueNameKo: string;
    regionNameKo: string;
    paymentType: string;
    method: string;
    amountKrw: number;
    receiptNo: string | null;
    paidAt: string | null;
  }>;
}

export function PlannerAnalyticsPage() {
  const [data, setData] = useState<PlannerAnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch<PlannerAnalyticsData>('/api/planner/analytics')
      .then(setData)
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return <div className="h-64 rounded-2xl bg-slate-200 animate-pulse" />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">대관 현황 및 정산 리포트</h1>
          <p className="text-sm text-slate-600">
            권역별 대관 진행 현황을 한눈에 확인하고 Excel(.xlsx) 또는 한글 PDF 정산서를 다운로드하세요.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href="/api/planner/analytics/export?format=xlsx"
            download="대관_정산_내역.xlsx"
            data-testid="btn-export-xlsx"
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            <FileSpreadsheet className="h-4 w-4" />
            Excel(.xlsx) 다운로드
          </a>
          <a
            href="/api/planner/analytics/export?format=pdf"
            download="대관_정산_리포트.pdf"
            data-testid="btn-export-pdf"
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            <FileText className="h-4 w-4" />
            PDF 정산서 다운로드
          </a>
        </div>
      </div>

      {/* KPI Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="text-xs text-slate-500">총 대관 신청 건수</div>
          <div className="mt-1 text-2xl font-extrabold text-slate-900">
            {data?.activeBookings.length ?? 0}건
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="text-xs text-slate-500">결제 정산 건수</div>
          <div className="mt-1 text-2xl font-extrabold text-slate-900">
            {data?.settlements.length ?? 0}건
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="text-xs text-slate-500">누적 결제 금액</div>
          <div className="mt-1 text-2xl font-extrabold text-indigo-700">
            {formatKrw(data?.totalPaidKrw ?? 0)}
          </div>
        </div>
      </div>

      {/* Regional Chart */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-base font-bold text-slate-900 mb-3">권역별 대관 신청 및 확정 현황</h2>
        <div className="h-64 w-full">
          {data && data.byRegion.length > 0 ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.byRegion}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="regionNameKo" fontSize={12} />
                <YAxis allowDecimals={false} fontSize={12} />
                <Tooltip />
                <Bar dataKey="bookingCount" name="전체 신청" fill="#6366f1" radius={[4, 4, 0, 0]} />
                <Bar dataKey="confirmedCount" name="최종 확정" fill="#10b981" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-full flex items-center justify-center text-xs text-slate-500">
              표시할 권역별 대관 데이터가 없습니다.
            </div>
          )}
        </div>
      </div>

      {/* Bookings & Settlements Table */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">대관 신청 및 정산 내역</h2>
          <Download className="h-4 w-4 text-slate-400" />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[600px] border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100 text-slate-700">
                <th className="p-2.5 text-left">신청번호</th>
                <th className="p-2.5 text-left">권역 / 공연장</th>
                <th className="p-2.5 text-left">공연명</th>
                <th className="p-2.5 text-center">상태</th>
                <th className="p-2.5 text-right">총 대관료</th>
                <th className="p-2.5 text-right">결제액</th>
              </tr>
            </thead>
            <tbody>
              {(data?.activeBookings ?? []).map((b) => (
                <tr key={b.id} className="border-b border-slate-100">
                  <td className="p-2.5 font-mono text-[11px]">{b.applicationNo}</td>
                  <td className="p-2.5">
                    [{b.regionNameKo}] <strong>{b.venueNameKo}</strong>
                  </td>
                  <td className="p-2.5">{b.performanceTitle}</td>
                  <td className="p-2.5 text-center font-semibold">
                    {BOOKING_STATUS_LABELS[b.status] ?? b.status}
                  </td>
                  <td className="p-2.5 text-right">{formatKrw(b.totalFeeKrw)}</td>
                  <td className="p-2.5 text-right font-bold text-indigo-700">
                    {formatKrw(b.paidKrw)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
