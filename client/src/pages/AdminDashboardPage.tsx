import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Globe,
  Headphones,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { ApiClientError, apiFetch, formatKrw } from '../api/client';

interface AdminSummary {
  totalUsers: number;
  pendingPartners: number;
  approvedVenues: number;
  pendingVenues: number;
  totalBookings: number;
  confirmedBookings: number;
  totalRevenueKrw: number;
  openCsTickets: number;
}

interface RegionRow {
  id: number;
  code: string;
  nameKo: string;
  venueCount: number;
  subRegionCount: number;
  isActive: boolean;
}

interface PartnerRow {
  id: number;
  email: string;
  name: string;
  organization: string;
  partnerApprovalStatus: string;
}

interface AdminVenueRow {
  id: number;
  nameKo: string;
  regionNameKo: string;
  partnerName: string;
  totalSeats: number;
  approvalStatus: string;
}

interface AdminUserRow {
  id: number;
  email: string;
  name: string;
  role: 'PLANNER' | 'PARTNER' | 'ADMIN';
  organization: string;
}

interface CsTicketRow {
  id: number;
  userName: string;
  category: string;
  subject: string;
  body: string;
  status: string;
  adminReply: string | null;
}

export function AdminDashboardPage() {
  const [summary, setSummary] = useState<AdminSummary | null>(null);
  const [regions, setRegions] = useState<RegionRow[]>([]);
  const [partners, setPartners] = useState<PartnerRow[]>([]);
  const [venues, setVenues] = useState<AdminVenueRow[]>([]);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [tickets, setTickets] = useState<CsTicketRow[]>([]);

  const [newRegionCode, setNewRegionCode] = useState('');
  const [newRegionName, setNewRegionName] = useState('');
  const [replyDraft, setReplyDraft] = useState<Record<number, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [aRes, rRes, pRes, vRes, uRes, cRes] = await Promise.all([
        apiFetch<{ summary: AdminSummary }>('/api/admin/analytics'),
        apiFetch<{ regions: RegionRow[] }>('/api/admin/regions'),
        apiFetch<{ partners: PartnerRow[] }>('/api/admin/partners'),
        apiFetch<{ venues: AdminVenueRow[] }>('/api/admin/venues'),
        apiFetch<{ users: AdminUserRow[] }>('/api/admin/users'),
        apiFetch<{ tickets: CsTicketRow[] }>('/api/cs-tickets'),
      ]);
      setSummary(aRes.summary);
      setRegions(rRes.regions ?? []);
      setPartners(pRes.partners ?? []);
      setVenues(vRes.venues ?? []);
      setUsers(uRes.users ?? []);
      setTickets(cRes.tickets ?? []);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '관리자 데이터를 불러오지 못했습니다.');
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handlePartnerApproval = async (id: number, status: 'APPROVED' | 'REJECTED') => {
    setError(null);
    try {
      await apiFetch(`/api/admin/partners/${id}/approval`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setMessage(`파트너 #${id} 상태가 ${status}(으)로 변경되었습니다.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '파트너 승인 변경 실패');
    }
  };

  const handleVenueApproval = async (id: number, status: 'APPROVED' | 'REJECTED') => {
    setError(null);
    try {
      await apiFetch(`/api/admin/venues/${id}/approval`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setMessage(`공연장 #${id} 상태가 ${status}(으)로 변경되었습니다.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '공연장 승인 변경 실패');
    }
  };

  const handleCreateRegion = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/admin/regions', {
        method: 'POST',
        body: JSON.stringify({
          code: newRegionCode.trim().toUpperCase(),
          nameKo: newRegionName.trim(),
          displayOrder: regions.length + 1,
          centerLat: 36.5,
          centerLng: 127.5,
          isActive: true,
        }),
      });
      setNewRegionCode('');
      setNewRegionName('');
      setMessage('새 권역 마스터가 추가되었습니다.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '권역 추가 실패');
    }
  };

  const handleDeleteRegion = async (id: number) => {
    setError(null);
    try {
      await apiFetch(`/api/admin/regions/${id}`, { method: 'DELETE' });
      setMessage('권역이 삭제되었습니다.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '권역 삭제 실패');
    }
  };

  const handleRoleChange = async (userId: number, role: string) => {
    setError(null);
    try {
      await apiFetch(`/api/admin/users/${userId}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      });
      setMessage(`사용자 #${userId}의 권한이 ${role}(으)로 변경되었습니다.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '권한 변경 실패');
    }
  };

  const handleResolveCs = async (ticketId: number) => {
    setError(null);
    try {
      await apiFetch(`/api/admin/cs-tickets/${ticketId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: 'RESOLVED',
          adminReply: replyDraft[ticketId] || '확인 및 조치 완료되었습니다.',
        }),
      });
      setMessage(`CS 문의 #${ticketId}가 해결 처리되었습니다.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'CS 처리 실패');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900 flex items-center gap-2">
          <ShieldCheck className="h-6 w-6 text-indigo-600" />
          시스템 관리자 포털
        </h1>
        <p className="text-sm text-slate-600">
          전국 권역 마스터 데이터, 파트너/공연장 입점 승인, 사용자 RBAC 권한 및 CS 문의를 총괄합니다.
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

      {/* Platform KPIs */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs text-slate-500">승인 공연장 / 대기</div>
            <div className="text-xl font-extrabold text-slate-900">
              {summary.approvedVenues} / <span className="text-amber-600">{summary.pendingVenues}</span>
            </div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs text-slate-500">확정 대관 / 전체 신청</div>
            <div className="text-xl font-extrabold text-slate-900">
              {summary.confirmedBookings} / {summary.totalBookings}
            </div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs text-slate-500">누적 플랫폼 결제액</div>
            <div className="text-xl font-extrabold text-indigo-700">
              {formatKrw(summary.totalRevenueKrw)}
            </div>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs text-slate-500">입점 대기 파트너 / 미처리 CS</div>
            <div className="text-xl font-extrabold text-rose-600">
              {summary.pendingPartners} / {summary.openCsTickets}
            </div>
          </div>
        </div>
      )}

      {/* Partner & Venue Approvals */}
      <div
        data-testid="admin-partner-approvals"
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4"
      >
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
          <CheckCircle2 className="h-5 w-5 text-indigo-600" />
          파트너 및 공연장 입점 승인 관리
        </h2>

        <div className="space-y-2">
          <h3 className="text-xs font-bold text-slate-600">파트너 계정 목록 ({partners.length})</h3>
          {partners.map((p) => (
            <div
              key={p.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs"
            >
              <div>
                <strong>{p.name}</strong> ({p.email} · {p.organization}) —{' '}
                <span className="font-bold text-indigo-700">{p.partnerApprovalStatus}</span>
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => void handlePartnerApproval(p.id, 'APPROVED')}
                  className="rounded bg-emerald-600 px-2.5 py-1 font-semibold text-white"
                >
                  승인
                </button>
                <button
                  type="button"
                  onClick={() => void handlePartnerApproval(p.id, 'REJECTED')}
                  className="rounded bg-rose-600 px-2.5 py-1 font-semibold text-white"
                >
                  반려
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="space-y-2 pt-2 border-t border-slate-100">
          <h3 className="text-xs font-bold text-slate-600">공연장 심사 목록 ({venues.length})</h3>
          <div className="max-h-64 overflow-y-auto space-y-1.5">
            {venues.map((v) => (
              <div
                key={v.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-semibold text-indigo-700 mr-1">[{v.regionNameKo}]</span>
                  <strong>{v.nameKo}</strong> ({v.totalSeats}석) —{' '}
                  <span className="font-bold">{v.approvalStatus}</span>
                </div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleVenueApproval(v.id, 'APPROVED')}
                    className="rounded bg-emerald-600 px-2.5 py-1 font-semibold text-white"
                  >
                    승인
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleVenueApproval(v.id, 'REJECTED')}
                    className="rounded bg-rose-600 px-2.5 py-1 font-semibold text-white"
                  >
                    반려
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Region Master Data */}
      <div
        data-testid="admin-region-master"
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3"
      >
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
          <Globe className="h-5 w-5 text-indigo-600" />
          전국 대단위 권역 마스터 관리
        </h2>
        <form onSubmit={(e) => void handleCreateRegion(e)} className="flex flex-wrap gap-2">
          <input
            type="text"
            required
            value={newRegionCode}
            onChange={(e) => setNewRegionCode(e.target.value)}
            placeholder="권역 코드 (예: SPECIAL_ZONE)"
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
          />
          <input
            type="text"
            required
            value={newRegionName}
            onChange={(e) => setNewRegionName(e.target.value)}
            placeholder="권역명 (예: 특별권)"
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
          />
          <button
            type="submit"
            className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white"
          >
            권역 추가
          </button>
        </form>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {regions.map((r) => (
            <div
              key={r.id}
              className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
            >
              <div>
                <strong>{r.nameKo}</strong> ({r.code}) · 공연장 {r.venueCount}곳
              </div>
              <button
                type="button"
                onClick={() => void handleDeleteRegion(r.id)}
                className="text-rose-600 font-semibold hover:underline"
              >
                삭제
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* User RBAC Management */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
          <Users className="h-5 w-5 text-indigo-600" />
          사용자 권한(RBAC) 관리
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100 text-slate-700">
                <th className="p-2 text-left">이름 / 이메일</th>
                <th className="p-2 text-left">소속</th>
                <th className="p-2 text-left">역할 변경</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="border-b border-slate-100">
                  <td className="p-2">
                    <strong>{u.name}</strong> ({u.email})
                  </td>
                  <td className="p-2 text-slate-600">{u.organization || '-'}</td>
                  <td className="p-2">
                    <select
                      value={u.role}
                      onChange={(e) => void handleRoleChange(u.id, e.target.value)}
                      className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                    >
                      <option value="PLANNER">PLANNER</option>
                      <option value="PARTNER">PARTNER</option>
                      <option value="ADMIN">ADMIN</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* CS Tickets */}
      <div
        data-testid="admin-cs-tickets"
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3"
      >
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
          <Headphones className="h-5 w-5 text-indigo-600" />
          CS 고객 문의 관리 ({tickets.length})
        </h2>
        {tickets.length === 0 ? (
          <p className="text-xs text-slate-500">접수된 CS 문의가 없습니다.</p>
        ) : (
          <div className="space-y-2.5">
            {tickets.map((t) => (
              <div
                key={t.id}
                className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="rounded bg-indigo-100 px-2 py-0.5 font-bold text-indigo-800 mr-1.5">
                      {t.status}
                    </span>
                    <strong>{t.subject}</strong> ({t.userName})
                  </div>
                </div>
                <p className="text-slate-600">{t.body}</p>
                {t.adminReply && (
                  <p className="text-emerald-700 font-medium">관리자 답변: {t.adminReply}</p>
                )}
                {t.status !== 'RESOLVED' && (
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={replyDraft[t.id] ?? ''}
                      onChange={(e) =>
                        setReplyDraft((prev) => ({ ...prev, [t.id]: e.target.value }))
                      }
                      placeholder="답변 내용 입력..."
                      className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => void handleResolveCs(t.id)}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      답변 및 해결 완료
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
