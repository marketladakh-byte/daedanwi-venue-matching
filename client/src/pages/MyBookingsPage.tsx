import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  CreditCard,
  Download,
  FileSignature,
  FileUp,
  RefreshCw,
} from 'lucide-react';
import {
  ApiClientError,
  apiFetch,
  BOOKING_STATUS_LABELS,
  formatKrw,
  SLOT_SHORT_LABELS,
} from '../api/client';
import { useAuth } from '../context/AuthContext';

interface BookingItem {
  id: number;
  applicationNo: string;
  venueId: number;
  venueNameKo: string;
  regionNameKo: string;
  performanceTitle: string;
  performanceGenre: string;
  hostOrg: string;
  organizerOrg: string;
  expectedAudienceCount: number;
  status: string;
  queueNumber: number;
  rejectionReason: string | null;
  supplementRequestReason: string | null;
  conditionalTerms: string | null;
  baseFeeKrw: number;
  ancillaryFeeKrw: number;
  vatKrw: number;
  totalFeeKrw: number;
  depositFeeKrw: number;
  paymentDueAt: string | null;
  slots: Array<{ slotDate: string; timeSlot: string; requestedSlotType: string; queueNumber: number }>;
  documents: Array<{
    id: number;
    docType: string;
    version: number;
    originalFilename: string;
    downloadUrl: string;
  }>;
  contract: {
    externalDocumentId: string;
    status: string;
    signerName: string;
    contractHashSha256: string;
    pdfUrl: string | null;
  } | null;
  payments: Array<{
    id: number;
    paymentType: string;
    method: string;
    amountKrw: number;
    status: string;
    receiptNo: string | null;
  }>;
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'CONFIRMED':
      return 'bg-emerald-100 text-emerald-800';
    case 'APPROVED':
    case 'CONTRACT_SIGNED':
    case 'PAYMENT_PENDING':
      return 'bg-indigo-100 text-indigo-800';
    case 'SUPPLEMENT_REQUESTED':
    case 'CONDITIONALLY_APPROVED':
      return 'bg-amber-100 text-amber-800';
    case 'REJECTED':
    case 'AUTO_CANCELLED':
    case 'CANCELLED':
      return 'bg-rose-100 text-rose-800';
    default:
      return 'bg-slate-100 text-slate-800';
  }
}

export function MyBookingsPage() {
  const { user } = useAuth();
  const [bookings, setBookings] = useState<BookingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Modals state
  const [esignTarget, setEsignTarget] = useState<BookingItem | null>(null);
  const [signerName, setSignerName] = useState(user?.name ?? '공연기획자 대표');
  const [payTarget, setPayTarget] = useState<BookingItem | null>(null);
  const [payMethod, setPayMethod] = useState<'CARD' | 'VIRTUAL_ACCOUNT' | 'BANK_TRANSFER'>('CARD');
  const [payType, setPayType] = useState<'DEPOSIT' | 'FULL'>('DEPOSIT');

  // Supplement upload state per booking
  const [supplementFile, setSupplementFile] = useState<Record<number, File | null>>({});
  const [supplementNote, setSupplementNote] = useState<Record<number, string>>({});

  const loadBookings = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ items: BookingItem[] }>('/api/bookings');
      setBookings(res.items ?? []);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '대관 목록을 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBookings();
  }, [loadBookings]);

  const handleSupplementUpload = async (bookingId: number) => {
    const file = supplementFile[bookingId];
    if (!file) {
      setError('재업로드할 보완 서류 파일을 선택해주세요.');
      return;
    }
    setError(null);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.append('docType', 'SUPPLEMENT');
      fd.append('file', file);
      if (supplementNote[bookingId]) {
        fd.append('supplementNote', supplementNote[bookingId]);
      }
      await apiFetch(`/api/bookings/${bookingId}/documents`, {
        method: 'POST',
        body: fd,
      });
      setMessage('보완 서류가 재업로드되어 서류 심사 중 상태로 전환되었습니다.');
      await loadBookings();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '보완 서류 업로드 실패');
    }
  };

  const handleTransition = async (bookingId: number, action: string) => {
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/bookings/${bookingId}/transition`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      setMessage('대관 상태가 업데이트되었습니다.');
      await loadBookings();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '상태 변경 실패');
    }
  };

  const handleConfirmEsign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!esignTarget) return;
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/bookings/${esignTarget.id}/contract/sign`, {
        method: 'POST',
        body: JSON.stringify({
          signerName: signerName || user?.name || '공연기획자',
          signatureData: `ESIGN_${esignTarget.id}_${Date.now()}`,
          agreedToTerms: true,
        }),
      });
      setEsignTarget(null);
      setMessage('전자계약서 서명이 완료되었습니다. 이제 보증금/대관료 결제를 진행해주세요.');
      await loadBookings();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '전자서명 처리 실패');
    }
  };

  const handleConfirmPay = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTarget) return;
    setError(null);
    setMessage(null);
    try {
      await apiFetch(`/api/bookings/${payTarget.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          method: payMethod,
          paymentType: payType,
          idempotencyKey: `ui-pay-${payTarget.id}-${Date.now()}`,
        }),
      });
      setPayTarget(null);
      setMessage('결제가 완료되어 대관이 최종 확정(CONFIRMED)되었습니다!');
      await loadBookings();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '결제 처리 실패');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">내 대관 신청 관리</h1>
          <p className="text-sm text-slate-600">
            신청 접수 순번, 심사 상태, 보완 서류 제출, 전자계약서 서명 및 보증금 결제를 관리합니다.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadBookings()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          새로고침
        </button>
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

      {loading ? (
        <div className="h-48 rounded-2xl bg-slate-200 animate-pulse" />
      ) : bookings.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
          진행 중인 대관 신청이 없습니다. 공연장 상세 페이지에서 대관을 신청해보세요.
        </div>
      ) : (
        <div className="space-y-4">
          {bookings.map((b) => (
            <div
              key={b.id}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <span
                      data-testid="booking-status-badge"
                      className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${statusBadgeClass(
                        b.status,
                      )}`}
                    >
                      {BOOKING_STATUS_LABELS[b.status] ?? b.status} ({b.status})
                    </span>
                    <span
                      data-testid="booking-queue-badge"
                      className="rounded-full bg-slate-900 px-2.5 py-0.5 text-xs font-bold text-white"
                    >
                      접수 순번 #{b.queueNumber}
                    </span>
                    <span className="text-xs text-slate-400">{b.applicationNo}</span>
                  </div>
                  <h2 className="text-lg font-bold text-slate-900">{b.performanceTitle}</h2>
                  <p className="text-xs text-slate-600">
                    [{b.regionNameKo}] <strong>{b.venueNameKo}</strong> · 예상 관객{' '}
                    {b.expectedAudienceCount.toLocaleString('ko-KR')}명
                  </p>
                </div>

                <div className="text-right">
                  <div className="text-xs text-slate-500">총 대관료 (VAT 포함)</div>
                  <div className="text-lg font-extrabold text-slate-900">
                    {formatKrw(b.totalFeeKrw)}
                  </div>
                  <div className="text-xs text-indigo-700 font-semibold">
                    보증금(30%): {formatKrw(b.depositFeeKrw)}
                  </div>
                </div>
              </div>

              {/* Slots */}
              <div className="flex flex-wrap gap-1.5">
                {b.slots.map((s, i) => (
                  <span
                    key={i}
                    className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700"
                  >
                    {s.slotDate} · {SLOT_SHORT_LABELS[s.timeSlot] ?? s.timeSlot} (순번 #{s.queueNumber})
                  </span>
                ))}
              </div>

              {b.paymentDueAt &&
                ['APPROVED', 'CONTRACT_SIGNED', 'PAYMENT_PENDING'].includes(b.status) && (
                  <div className="rounded-lg bg-indigo-50 px-3 py-2 text-xs text-indigo-800">
                    계약·결제 마감 기한: <strong>{new Date(b.paymentDueAt).toLocaleString('ko-KR')}</strong>
                  </div>
                )}

              {b.supplementRequestReason && b.status === 'SUPPLEMENT_REQUESTED' && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2">
                  <div className="text-xs font-bold text-amber-900">
                    서류 보완 요청 사유: {b.supplementRequestReason}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="file"
                      accept=".pdf,.docx,.png,.jpg,.jpeg"
                      onChange={(e) =>
                        setSupplementFile((prev) => ({
                          ...prev,
                          [b.id]: e.target.files?.[0] ?? null,
                        }))
                      }
                      className="text-xs"
                    />
                    <input
                      type="text"
                      placeholder="보완 메모 (선택)"
                      value={supplementNote[b.id] ?? ''}
                      onChange={(e) =>
                        setSupplementNote((prev) => ({ ...prev, [b.id]: e.target.value }))
                      }
                      className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSupplementUpload(b.id)}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
                    >
                      <FileUp className="h-3.5 w-3.5" />
                      보완 서류 재업로드
                    </button>
                  </div>
                </div>
              )}

              {b.conditionalTerms && b.status === 'CONDITIONALLY_APPROVED' && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs text-amber-900">
                    <strong>조건부 승인 조건:</strong> {b.conditionalTerms}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleTransition(b.id, 'ACCEPT_CONDITIONS')}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    조건 수락 및 승인 확정
                  </button>
                </div>
              )}

              {b.rejectionReason &&
                (b.status === 'REJECTED' || b.status === 'AUTO_CANCELLED') && (
                  <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800">
                    사유: {b.rejectionReason}
                  </div>
                )}

              {/* Documents & Actions */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                <div className="flex flex-wrap gap-1.5">
                  {b.documents.map((doc) => (
                    <a
                      key={doc.id}
                      href={doc.downloadUrl}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                    >
                      <Download className="h-3 w-3" />
                      {doc.docType} v{doc.version}
                    </a>
                  ))}
                  {b.contract?.pdfUrl && (
                    <a
                      href={b.contract.pdfUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white"
                    >
                      <Download className="h-3 w-3" />
                      전자계약서 PDF
                    </a>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {b.status === 'APPROVED' && (
                    <button
                      type="button"
                      data-testid="btn-esign-open"
                      onClick={() => {
                        setSignerName(user?.name ?? '공연기획자 대표');
                        setEsignTarget(b);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                    >
                      <FileSignature className="h-3.5 w-3.5" />
                      계약서 전자서명
                    </button>
                  )}

                  {(b.status === 'CONTRACT_SIGNED' || b.status === 'PAYMENT_PENDING') && (
                    <button
                      type="button"
                      data-testid="btn-pay-open"
                      onClick={() => setPayTarget(b)}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                    >
                      <CreditCard className="h-3.5 w-3.5" />
                      보증금/대관료 결제
                    </button>
                  )}

                  {![
                    'CONFIRMED',
                    'REJECTED',
                    'AUTO_CANCELLED',
                    'CANCELLED',
                  ].includes(b.status) && (
                    <button
                      type="button"
                      onClick={() => void handleTransition(b.id, 'CANCEL')}
                      className="rounded-lg border border-rose-300 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                    >
                      신청 취소
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* E-Sign Modal */}
      {esignTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <form
            onSubmit={(e) => void handleConfirmEsign(e)}
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl space-y-4"
          >
            <h3 className="text-lg font-bold text-slate-900">대관 표준계약서 전자서명</h3>
            <p className="text-xs text-slate-600">
              <strong>{esignTarget.venueNameKo}</strong> — {esignTarget.performanceTitle} ({formatKrw(esignTarget.totalFeeKrw)})
            </p>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">서명자 성명</label>
              <input
                type="text"
                required
                value={signerName}
                onChange={(e) => setSignerName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
              전자서명 완료 시 SHA-256 해시가 기록된 공식 PDF 계약서가 자동 생성됩니다.
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEsignTarget(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                취소
              </button>
              <button
                type="submit"
                data-testid="btn-esign-confirm"
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                전자서명 확정
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Payment Modal */}
      {payTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <form
            onSubmit={(e) => void handleConfirmPay(e)}
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl space-y-4"
          >
            <h3 className="text-lg font-bold text-slate-900">대관료 PG 결제</h3>
            <p className="text-xs text-slate-600">
              {payTarget.venueNameKo} — {payTarget.performanceTitle}
            </p>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-700">결제 구분</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPayType('DEPOSIT')}
                  className={`rounded-lg border p-2.5 text-xs font-semibold ${
                    payType === 'DEPOSIT'
                      ? 'border-indigo-600 bg-indigo-50 text-indigo-800'
                      : 'border-slate-200 text-slate-600'
                  }`}
                >
                  보증금 30%
                  <div className="font-extrabold mt-0.5">{formatKrw(payTarget.depositFeeKrw)}</div>
                </button>
                <button
                  type="button"
                  onClick={() => setPayType('FULL')}
                  className={`rounded-lg border p-2.5 text-xs font-semibold ${
                    payType === 'FULL'
                      ? 'border-indigo-600 bg-indigo-50 text-indigo-800'
                      : 'border-slate-200 text-slate-600'
                  }`}
                >
                  전액 결제 100%
                  <div className="font-extrabold mt-0.5">{formatKrw(payTarget.totalFeeKrw)}</div>
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">결제 수단</label>
              <select
                value={payMethod}
                onChange={(e) =>
                  setPayMethod(e.target.value as 'CARD' | 'VIRTUAL_ACCOUNT' | 'BANK_TRANSFER')
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="CARD">신용/체크카드 (CARD)</option>
                <option value="VIRTUAL_ACCOUNT">가상계좌 (VIRTUAL_ACCOUNT)</option>
                <option value="BANK_TRANSFER">계좌이체 (BANK_TRANSFER)</option>
              </select>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPayTarget(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                취소
              </button>
              <button
                type="submit"
                data-testid="btn-pay-confirm"
                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                결제 및 최종 확정
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
