import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FileUp, X } from 'lucide-react';
import { ApiClientError, apiFetch, formatKrw, SLOT_LABELS } from '../../api/client';

export interface AncillaryFeeOption {
  id: number;
  category: string;
  itemName: string;
  unitType: string;
  unitPriceKrw: number;
}

interface BookingWizardModalProps {
  venueId: number;
  venueNameKo: string;
  totalSeats: number;
  allowLateNightWork: boolean;
  initialDate: string;
  initialSlot: string;
  ancillaryFees: AncillaryFeeOption[];
  tourPlanId?: number;
  onClose: () => void;
}

const DOC_FIELDS = [
  { key: 'PERFORMANCE_PROPOSAL', label: '공연 기획서 (필수)' },
  { key: 'CAST_STAFF_ROSTER', label: '출연진/스태프 명단 (필수)' },
  { key: 'SAFETY_PLAN', label: '안전 관리 계획서 (필수)' },
  { key: 'BUSINESS_REG_CERT', label: '사업자등록증 (필수)' },
] as const;

export function BookingWizardModal({
  venueId,
  venueNameKo,
  totalSeats,
  allowLateNightWork,
  initialDate,
  initialSlot,
  ancillaryFees,
  tourPlanId,
  onClose,
}: BookingWizardModalProps) {
  const navigate = useNavigate();

  const [slotDate, setSlotDate] = useState(initialDate);
  const [timeSlot, setTimeSlot] = useState(initialSlot || 'AFTERNOON');
  const [performanceTitle, setPerformanceTitle] = useState('');
  const [performanceGenre, setPerformanceGenre] = useState('CONCERT');
  const [hostOrg, setHostOrg] = useState('서울문화기획');
  const [organizerOrg, setOrganizerOrg] = useState('서울문화기획');
  const [organizerContact, setOrganizerContact] = useState('010-1234-5678');
  const [expectedAudienceCount, setExpectedAudienceCount] = useState(
    Math.min(200, totalSeats),
  );
  const [notes, setNotes] = useState('');
  const [selectedAncillary, setSelectedAncillary] = useState<Record<number, number>>({});
  const [files, setFiles] = useState<Record<string, File | null>>({
    PERFORMANCE_PROPOSAL: null,
    CAST_STAFF_ROSTER: null,
    SAFETY_PLAN: null,
    BUSINESS_REG_CERT: null,
  });

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildSegments = (dateStr: string, slot: string) => {
    const tz = '+09:00';
    if (slot === 'MORNING') {
      return [
        { phase: 'SETUP', startDatetime: `${dateStr}T09:00:00${tz}`, endDatetime: `${dateStr}T09:30:00${tz}`, notes: '무대 셋업' },
        { phase: 'REHEARSAL', startDatetime: `${dateStr}T09:30:00${tz}`, endDatetime: `${dateStr}T10:15:00${tz}`, notes: '리허설' },
        { phase: 'PERFORMANCE', startDatetime: `${dateStr}T10:15:00${tz}`, endDatetime: `${dateStr}T11:30:00${tz}`, notes: '본공연' },
        { phase: 'STRIKE', startDatetime: `${dateStr}T11:30:00${tz}`, endDatetime: `${dateStr}T12:00:00${tz}`, notes: '철수' },
      ];
    }
    if (slot === 'EVENING') {
      return [
        { phase: 'SETUP', startDatetime: `${dateStr}T18:00:00${tz}`, endDatetime: `${dateStr}T18:45:00${tz}`, notes: '무대 셋업' },
        { phase: 'REHEARSAL', startDatetime: `${dateStr}T18:45:00${tz}`, endDatetime: `${dateStr}T19:30:00${tz}`, notes: '리허설' },
        { phase: 'PERFORMANCE', startDatetime: `${dateStr}T19:30:00${tz}`, endDatetime: `${dateStr}T21:15:00${tz}`, notes: '본공연' },
        { phase: 'STRIKE', startDatetime: `${dateStr}T21:15:00${tz}`, endDatetime: `${dateStr}T22:00:00${tz}`, notes: '철수' },
      ];
    }
    if (slot === 'FULL_DAY') {
      return [
        { phase: 'SETUP', startDatetime: `${dateStr}T09:00:00${tz}`, endDatetime: `${dateStr}T12:00:00${tz}`, notes: '전일 셋업' },
        { phase: 'REHEARSAL', startDatetime: `${dateStr}T13:00:00${tz}`, endDatetime: `${dateStr}T16:00:00${tz}`, notes: '전일 리허설' },
        { phase: 'PERFORMANCE', startDatetime: `${dateStr}T18:00:00${tz}`, endDatetime: `${dateStr}T20:30:00${tz}`, notes: '본공연' },
        { phase: 'STRIKE', startDatetime: `${dateStr}T20:30:00${tz}`, endDatetime: `${dateStr}T22:00:00${tz}`, notes: '철수' },
      ];
    }
    return [
      { phase: 'SETUP', startDatetime: `${dateStr}T13:00:00${tz}`, endDatetime: `${dateStr}T13:45:00${tz}`, notes: '무대 셋업' },
      { phase: 'REHEARSAL', startDatetime: `${dateStr}T13:45:00${tz}`, endDatetime: `${dateStr}T14:30:00${tz}`, notes: '리허설' },
      { phase: 'PERFORMANCE', startDatetime: `${dateStr}T14:30:00${tz}`, endDatetime: `${dateStr}T16:15:00${tz}`, notes: '본공연' },
      { phase: 'STRIKE', startDatetime: `${dateStr}T16:15:00${tz}`, endDatetime: `${dateStr}T17:00:00${tz}`, notes: '철수' },
    ];
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const formData = new FormData();
      formData.append('venueId', String(venueId));
      if (tourPlanId) formData.append('tourPlanId', String(tourPlanId));
      formData.append('performanceTitle', performanceTitle);
      formData.append('performanceGenre', performanceGenre);
      formData.append('hostOrg', hostOrg);
      formData.append('organizerOrg', organizerOrg);
      formData.append('organizerContact', organizerContact);
      formData.append('expectedAudienceCount', String(expectedAudienceCount));
      formData.append('notes', notes);
      formData.append('slots', JSON.stringify([{ slotDate, timeSlot }]));
      formData.append('scheduleSegments', JSON.stringify(buildSegments(slotDate, timeSlot)));

      const ancItems = Object.entries(selectedAncillary)
        .filter(([, qty]) => qty > 0)
        .map(([feeId, quantity]) => ({ feeId: Number(feeId), quantity }));
      formData.append('ancillaryItems', JSON.stringify(ancItems));

      for (const doc of DOC_FIELDS) {
        const f = files[doc.key];
        if (f) {
          formData.append(doc.key, f);
        }
      }

      await apiFetch('/api/bookings', {
        method: 'POST',
        body: formData,
      });

      onClose();
      navigate('/bookings');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : '대관 신청 제출에 실패했습니다.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-x-0 bottom-0 top-16 z-40 flex items-center justify-center bg-slate-900/60 p-4 overflow-y-auto">
      <div
        data-testid="booking-wizard"
        className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl border border-slate-200 max-h-[82vh] overflow-y-auto"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 bg-white px-5 py-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">대관 신청서 작성</h2>
            <p className="text-xs text-slate-500">
              {venueNameKo} (최대 {totalSeats.toLocaleString('ko-KR')}석)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            aria-label="닫기"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">대관 희망 일자</label>
              <input
                type="date"
                required
                value={slotDate}
                onChange={(e) => setSlotDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">대관 시간대</label>
              <select
                value={timeSlot}
                onChange={(e) => setTimeSlot(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="MORNING">{SLOT_LABELS.MORNING}</option>
                <option value="AFTERNOON">{SLOT_LABELS.AFTERNOON}</option>
                <option value="EVENING">{SLOT_LABELS.EVENING}</option>
                <option value="FULL_DAY">{SLOT_LABELS.FULL_DAY}</option>
                {allowLateNightWork && (
                  <option value="LATE_NIGHT_SETUP">{SLOT_LABELS.LATE_NIGHT_SETUP}</option>
                )}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">공연명</label>
              <input
                type="text"
                required
                value={performanceTitle}
                onChange={(e) => setPerformanceTitle(e.target.value)}
                placeholder="예: 2026 전국 투어 클래식 갈라 콘서트"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">공연 장르</label>
              <select
                value={performanceGenre}
                onChange={(e) => setPerformanceGenre(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="CONCERT">콘서트 / 음악</option>
                <option value="MUSICAL">뮤지컬</option>
                <option value="THEATER">연극</option>
                <option value="CLASSICAL">클래식 / 오페라</option>
                <option value="DANCE">무용 / 발레</option>
                <option value="OTHER">기타</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">주최 기관</label>
              <input
                type="text"
                required
                value={hostOrg}
                onChange={(e) => setHostOrg(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">주관 기관</label>
              <input
                type="text"
                required
                value={organizerOrg}
                onChange={(e) => setOrganizerOrg(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">담당자 연락처</label>
              <input
                type="text"
                required
                value={organizerContact}
                onChange={(e) => setOrganizerContact(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                예상 관객 수 (최대 {totalSeats.toLocaleString('ko-KR')}석)
              </label>
              <input
                type="number"
                required
                min={1}
                max={totalSeats}
                value={expectedAudienceCount}
                onChange={(e) => setExpectedAudienceCount(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">특이사항 / 비고</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="셋업 장비 반입 요청 등"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          {ancillaryFees.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-xs font-bold text-slate-700 mb-2">부대설비 선택 (선택사항)</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {ancillaryFees.map((fee) => {
                  const checked = (selectedAncillary[fee.id] ?? 0) > 0;
                  return (
                    <label
                      key={fee.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setSelectedAncillary((prev) => ({
                              ...prev,
                              [fee.id]: e.target.checked ? 1 : 0,
                            }))
                          }
                        />
                        <span className="font-medium text-slate-800">{fee.itemName}</span>
                      </span>
                      <span className="font-semibold text-indigo-700">
                        {formatKrw(fee.unitPriceKrw)}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <div className="rounded-xl border border-indigo-100 bg-indigo-50/40 p-3 space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-bold text-indigo-900">
              <FileUp className="h-4 w-4" />
              필수 제출 서류 4종 첨부 (PDF, DOCX, PNG, JPG · 최대 20MB)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {DOC_FIELDS.map((doc) => (
                <div key={doc.key} className="rounded-lg border border-slate-200 bg-white p-2.5">
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    {doc.label}
                  </label>
                  <input
                    type="file"
                    name={doc.key}
                    accept=".pdf,.docx,.doc,.xlsx,.hwp,.png,.jpg,.jpeg"
                    onChange={(e) =>
                      setFiles((prev) => ({
                        ...prev,
                        [doc.key]: e.target.files?.[0] ?? null,
                      }))
                    }
                    className="w-full text-xs text-slate-600 file:mr-2 file:rounded file:border-0 file:bg-indigo-50 file:px-2 file:py-1 file:text-xs file:font-semibold file:text-indigo-700"
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              취소
            </button>
            <button
              type="submit"
              disabled={submitting}
              data-testid="booking-submit"
              className="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              {submitting ? '제출 중...' : '대관 신청서 제출'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
