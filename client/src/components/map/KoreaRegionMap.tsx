import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarCheck, MapPin, RotateCcw, Users } from 'lucide-react';
import { formatKrw, SEAT_TIER_LABELS } from '../../api/client';

export interface RegionSummaryItem {
  code: string;
  nameKo: string;
  venueCount: number;
  totalAvailableDays: number;
}

export interface MapPinItem {
  id: number;
  nameKo: string;
  regionCode: string;
  regionNameKo: string;
  subRegion: string;
  seatTier: string;
  totalSeats: number;
  lat: number;
  lng: number;
  monthlyAvailableDays: number;
  minBaseFeeKrw: number;
}

interface KoreaRegionMapProps {
  month: string;
  selectedRegion: string;
  regionSummary: RegionSummaryItem[];
  pins: MapPinItem[];
  onSelectRegion: (regionCode: string) => void;
}

const REGION_SHAPES: Record<
  string,
  { path: string; labelX: number; labelY: number; fill: string; activeFill: string }
> = {
  CAPITAL: {
    path: 'M 105 55 L 185 45 L 205 110 L 165 145 L 115 130 L 95 90 Z',
    labelX: 150,
    labelY: 96,
    fill: '#e0e7ff',
    activeFill: '#4f46e5',
  },
  GANGWON_JEJU: {
    path: 'M 188 42 L 285 38 L 320 120 L 275 155 L 208 118 Z M 95 430 L 175 424 L 185 458 L 98 462 Z',
    labelX: 252,
    labelY: 95,
    fill: '#ccfbf1',
    activeFill: '#0d9488',
  },
  CHUNGCHEONG: {
    path: 'M 110 135 L 205 125 L 245 170 L 215 230 L 118 225 L 90 175 Z',
    labelX: 165,
    labelY: 180,
    fill: '#fef3c7',
    activeFill: '#d97706',
  },
  HONAM: {
    path: 'M 95 230 L 202 232 L 198 345 L 115 370 L 72 315 Z',
    labelX: 142,
    labelY: 295,
    fill: '#dcfce7',
    activeFill: '#16a34a',
  },
  YEONGNAM: {
    path: 'M 205 175 L 312 155 L 332 285 L 275 352 L 200 342 L 205 235 Z',
    labelX: 266,
    labelY: 260,
    fill: '#ffe4e6',
    activeFill: '#e11d48',
  },
};

function projectToSvg(lat: number, lng: number): { x: number; y: number } {
  // Project Korean peninsula & Jeju (lat 33.0..38.6, lng 125.5..129.8) into SVG 0..400 x 0..480
  if (lat < 34.0) {
    // Jeju Island inset
    const x = 108 + ((lng - 126.1) / 0.9) * 65;
    const y = 434 + ((33.55 - lat) / 0.4) * 20;
    return { x: Math.max(100, Math.min(180, x)), y: Math.max(430, Math.min(458, y)) };
  }
  const x = 68 + ((lng - 125.8) / 3.8) * 265;
  const y = 38 + ((38.4 - lat) / 4.2) * 335;
  return { x: Math.max(55, Math.min(350, x)), y: Math.max(35, Math.min(380, y)) };
}

function layoutPinsWithoutOverlap(pins: MapPinItem[]): Array<{ pin: MapPinItem; x: number; y: number }> {
  const placed: Array<{ pin: MapPinItem; x: number; y: number }> = [];
  const minDist = 24;

  for (const pin of pins) {
    const base = projectToSvg(pin.lat, pin.lng);
    let x = base.x;
    let y = base.y;

    const collides = (cx: number, cy: number) =>
      placed.some((p) => Math.hypot(p.x - cx, p.y - cy) < minDist);

    if (collides(x, y)) {
      let found = false;
      for (let ring = 1; ring <= 8 && !found; ring += 1) {
        const radius = ring * minDist;
        const steps = 6 * ring;
        for (let s = 0; s < steps; s += 1) {
          const angle = (2 * Math.PI * s) / steps;
          const nx = Math.max(18, Math.min(382, base.x + Math.cos(angle) * radius));
          const ny = Math.max(18, Math.min(462, base.y + Math.sin(angle) * radius));
          if (!collides(nx, ny)) {
            x = nx;
            y = ny;
            found = true;
            break;
          }
        }
      }
    }

    placed.push({ pin, x, y });
  }

  return placed;
}

export function KoreaRegionMap({
  month,
  selectedRegion,
  regionSummary,
  pins,
  onSelectRegion,
}: KoreaRegionMapProps) {
  const [activePin, setActivePin] = useState<MapPinItem | null>(null);
  const summaryByCode = new Map(regionSummary.map((r) => [r.code, r]));
  const laidOutPins = layoutPinsWithoutOverlap(pins);

  return (
    <div
      data-testid="korea-region-map"
      className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">전국 5대 권역 대관 현황 지도</h2>
          <p className="text-xs text-slate-500">
            기준월 {month} · 권역을 클릭해 필터링하거나 공연장 핀을 선택해 당월 대관 가능 일수를 확인하세요.
          </p>
        </div>
        {selectedRegion && (
          <button
            type="button"
            onClick={() => {
              onSelectRegion('');
              setActivePin(null);
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            전국 전체 보기
          </button>
        )}
      </div>

      {/* Quick clickable region pills for both accessibility & mobile clarity */}
      <div className="flex flex-wrap gap-1.5 mb-3">
        {regionSummary.map((r) => {
          const isSelected = selectedRegion === r.code;
          return (
            <button
              key={r.code}
              type="button"
              data-testid={`map-region-${r.code}`}
              onClick={() => onSelectRegion(isSelected ? '' : r.code)}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                isSelected
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {r.nameKo} ({r.venueCount})
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className="lg:col-span-7 relative rounded-xl bg-sky-50/70 border border-sky-100 p-2 overflow-hidden">
          <svg
            viewBox="0 0 400 480"
            className="w-full max-h-[380px] mx-auto select-none"
            role="img"
            aria-label="대한민국 5대 권역 지도"
          >
            {Object.entries(REGION_SHAPES).map(([code, shape]) => {
              const info = summaryByCode.get(code);
              const isSelected = selectedRegion === code;
              return (
                <g
                  key={code}
                  onClick={() => onSelectRegion(isSelected ? '' : code)}
                  className="cursor-pointer transition-opacity hover:opacity-90"
                >
                  <path
                    d={shape.path}
                    fill={isSelected ? shape.activeFill : shape.fill}
                    stroke={isSelected ? '#1e1b4b' : '#64748b'}
                    strokeWidth={isSelected ? 2.5 : 1.2}
                    strokeLinejoin="round"
                  />
                  <text
                    x={shape.labelX}
                    y={shape.labelY}
                    textAnchor="middle"
                    fontSize="12"
                    fontWeight="700"
                    fill={isSelected ? '#ffffff' : '#1e293b'}
                  >
                    {info?.nameKo ?? code}
                  </text>
                  <text
                    x={shape.labelX}
                    y={shape.labelY + 14}
                    textAnchor="middle"
                    fontSize="10"
                    fill={isSelected ? '#e0e7ff' : '#475569'}
                  >
                    {info ? `${info.venueCount}곳 · 가능 ${info.totalAvailableDays}일` : ''}
                  </text>
                </g>
              );
            })}

            {/* Venue pins with collision-free spacing & monthly available days badges */}
            {laidOutPins.map(({ pin, x, y }) => {
              const isFocused = activePin?.id === pin.id;
              return (
                <g
                  key={pin.id}
                  data-testid={`map-pin-${pin.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setActivePin(pin);
                  }}
                  className="cursor-pointer"
                >
                  <circle
                    cx={x}
                    cy={y}
                    r={isFocused ? 12 : 10}
                    fill={pin.monthlyAvailableDays > 0 ? '#4f46e5' : '#94a3b8'}
                    stroke="#ffffff"
                    strokeWidth="2"
                  />
                  <text
                    x={x}
                    y={y + 3.5}
                    textAnchor="middle"
                    fontSize="9"
                    fontWeight="700"
                    fill="#ffffff"
                  >
                    {pin.monthlyAvailableDays}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        <div className="lg:col-span-5 flex flex-col gap-3">
          {activePin ? (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-4 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="inline-block rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                    {activePin.regionNameKo} · {activePin.subRegion}
                  </span>
                  <h3 className="mt-1 text-base font-bold text-slate-900">{activePin.nameKo}</h3>
                </div>
                <span className="rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-bold text-white shrink-0">
                  당월 {activePin.monthlyAvailableDays}일 가능
                </span>
              </div>
              <div className="flex flex-wrap gap-3 text-xs text-slate-600">
                <span className="inline-flex items-center gap-1">
                  <Users className="h-3.5 w-3.5" />
                  {activePin.totalSeats.toLocaleString('ko-KR')}석 ({SEAT_TIER_LABELS[activePin.seatTier] ?? activePin.seatTier})
                </span>
                <span className="inline-flex items-center gap-1">
                  <CalendarCheck className="h-3.5 w-3.5" />
                  최저 {formatKrw(activePin.minBaseFeeKrw)}~
                </span>
              </div>
              <Link
                to={`/venues/${activePin.id}`}
                className="mt-2 inline-flex w-full items-center justify-center rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                공연장 상세 · 실시간 일정 보기
              </Link>
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-xs text-slate-600">
              <div className="flex items-center gap-1.5 font-semibold text-slate-800 mb-1">
                <MapPin className="h-4 w-4 text-indigo-500" />
                지도 핀 미리보기
              </div>
              지도의 원형 숫자 핀은 각 공연장의 <strong>당월 대관 가능 일수</strong>를 나타냅니다. 핀을 클릭하면 공연장 요약 정보를 바로 확인할 수 있습니다.
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <h4 className="text-xs font-bold text-slate-700 mb-2">권역별 요약 ({month})</h4>
            <div className="space-y-1.5">
              {regionSummary.map((r) => (
                <div
                  key={r.code}
                  className="flex items-center justify-between text-xs text-slate-700"
                >
                  <span className="font-medium">{r.nameKo}</span>
                  <span>
                    공연장 <strong>{r.venueCount}</strong>곳 · 대관 가능{' '}
                    <strong className="text-indigo-700">{r.totalAvailableDays}일</strong>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
