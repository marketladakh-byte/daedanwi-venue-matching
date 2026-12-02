import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarDays, MapPin, Search, SlidersHorizontal, Users } from 'lucide-react';
import {
  apiFetch,
  formatKrw,
  SEAT_TIER_LABELS,
  VENUE_TYPE_LABELS,
} from '../api/client';
import {
  KoreaRegionMap,
  type MapPinItem,
  type RegionSummaryItem,
} from '../components/map/KoreaRegionMap';

interface RegionItem {
  id: number;
  code: string;
  nameKo: string;
  subRegions: Array<{ id: number; sidoName: string; sigunguName: string }>;
}

interface VenueListItem {
  id: number;
  nameKo: string;
  nameEn: string;
  regionCode: string;
  regionNameKo: string;
  sido: string;
  sigungu: string;
  roadAddress: string;
  venueType: string;
  genres: string[];
  totalSeats: number;
  seatTier: string;
  stageWidthM: number;
  stageDepthM: number;
  stageHeightM: number;
  battenCount: number;
  allowLateNightWork: boolean;
  monthlyAvailableDays: number;
  minBaseFeeKrw: number;
}

export function ExplorePage() {
  const [regions, setRegions] = useState<RegionItem[]>([]);
  const [selectedRegion, setSelectedRegion] = useState('');
  const [sigungu, setSigungu] = useState('');
  const [seatTier, setSeatTier] = useState('');
  const [venueType, setVenueType] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [searchText, setSearchText] = useState('');
  const [sort, setSort] = useState('recommended');

  const [venues, setVenues] = useState<VenueListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [mapMonth, setMapMonth] = useState('');
  const [regionSummary, setRegionSummary] = useState<RegionSummaryItem[]>([]);
  const [pins, setPins] = useState<MapPinItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void apiFetch<{ regions: RegionItem[] }>('/api/regions').then((res) => {
      setRegions(res.regions ?? []);
    });
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);

    const venueParams = new URLSearchParams();
    if (selectedRegion) venueParams.set('region', selectedRegion);
    if (sigungu.trim()) venueParams.set('sigungu', sigungu.trim());
    if (seatTier) venueParams.set('seatTier', seatTier);
    if (venueType) venueParams.set('venueType', venueType);
    if (dateFrom) venueParams.set('dateFrom', dateFrom);
    if (dateTo) venueParams.set('dateTo', dateTo);
    if (searchText.trim()) venueParams.set('q', searchText.trim());
    if (sort) venueParams.set('sort', sort);
    venueParams.set('limit', '50');

    const mapParams = new URLSearchParams();
    if (selectedRegion) mapParams.set('region', selectedRegion);
    if (seatTier) mapParams.set('seatTier', seatTier);
    if (venueType) mapParams.set('venueType', venueType);
    if (searchText.trim()) mapParams.set('q', searchText.trim());

    Promise.all([
      apiFetch<{ items: VenueListItem[]; total: number }>(
        `/api/venues?${venueParams.toString()}`,
      ),
      apiFetch<{
        month: string;
        regionSummary: RegionSummaryItem[];
        pins: MapPinItem[];
      }>(`/api/venues/map?${mapParams.toString()}`),
    ])
      .then(([vRes, mRes]) => {
        if (!active) return;
        setVenues(vRes.items ?? []);
        setTotal(vRes.total ?? 0);
        setMapMonth(mRes.month ?? '');
        setRegionSummary(mRes.regionSummary ?? []);
        setPins(mRes.pins ?? []);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [selectedRegion, sigungu, seatTier, venueType, dateFrom, dateTo, searchText, sort]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">
            전국 대단위 권역별 공연장 탐색
          </h1>
          <p className="text-sm text-slate-600">
            5대 권역 지도와 상세 규격·실시간 가용 일정을 한눈에 비교하고 대관 신청까지 원스톱으로 진행하세요.
          </p>
        </div>
        <div className="text-sm font-semibold text-indigo-700">
          검색 결과 총 {total}개 공연장
        </div>
      </div>

      {/* Interactive 5-Region Korea Map */}
      <KoreaRegionMap
        month={mapMonth}
        selectedRegion={selectedRegion}
        regionSummary={regionSummary}
        pins={pins}
        onSelectRegion={(code) => setSelectedRegion(code)}
      />

      {/* Multi-Condition Filter Bar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
          <SlidersHorizontal className="h-4 w-4 text-indigo-600" />
          다중 조건 검색 필터
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">대단위 권역</label>
            <select
              data-testid="filter-region"
              value={selectedRegion}
              onChange={(e) => setSelectedRegion(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">전국 전체 (5대 권역)</option>
              {regions.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.nameKo}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">시/군/구 검색</label>
            <input
              type="text"
              data-testid="filter-sigungu"
              value={sigungu}
              onChange={(e) => setSigungu(e.target.value)}
              placeholder="예: 청주시, 종로구, 해운대구"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">좌석 규모</label>
            <select
              data-testid="filter-seat-tier"
              value={seatTier}
              onChange={(e) => setSeatTier(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">전체 좌석 규모</option>
              <option value="SMALL">소극장 (&lt;300석)</option>
              <option value="MEDIUM">중극장 (300~999석)</option>
              <option value="LARGE">대극장 (1,000석 이상)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">공연장명 / 키워드</label>
            <div className="relative">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                data-testid="filter-search-input"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="청주예술의전당, 콘서트..."
                className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm"
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">공연장 유형</label>
            <select
              value={venueType}
              onChange={(e) => setVenueType(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">전체 유형</option>
              {Object.entries(VENUE_TYPE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">희망 시작일</label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">희망 종료일</label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">정렬</label>
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="recommended">추천순</option>
              <option value="available_desc">대관 가능 일수 많은순</option>
              <option value="seats_desc">객석 수 많은순</option>
              <option value="seats_asc">객석 수 적은순</option>
              <option value="price_asc">대관료 낮은순</option>
              <option value="price_desc">대관료 높은순</option>
            </select>
          </div>
        </div>
      </div>

      {/* Venue Cards Grid */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-52 rounded-2xl bg-slate-200 animate-pulse" />
          ))}
        </div>
      ) : venues.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
          선택하신 조건에 해당하는 공연장이 없습니다. 필터를 조정해 다시 검색해보세요.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {venues.map((v) => (
            <Link
              key={v.id}
              to={`/venues/${v.id}`}
              data-testid={`venue-card-${v.id}`}
              className="group rounded-2xl border border-slate-200 bg-white p-5 shadow-sm hover:border-indigo-400 hover:shadow-md transition-all flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="inline-flex items-center rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700">
                    {v.regionNameKo} · {v.sigungu}
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-bold text-emerald-700">
                    <CalendarDays className="h-3.5 w-3.5" />
                    당월 {v.monthlyAvailableDays}일 가능
                  </span>
                </div>

                <h3 className="text-base font-bold text-slate-900 group-hover:text-indigo-700 transition-colors">
                  {v.nameKo}
                </h3>
                <p className="text-xs text-slate-400 mb-2">{v.nameEn}</p>
                <p className="text-xs text-slate-600 flex items-center gap-1 mb-3">
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span className="truncate">{v.roadAddress}</span>
                </p>

                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  <span className="rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                    <Users className="h-3 w-3 inline mr-1" />
                    {v.totalSeats.toLocaleString('ko-KR')}석 ({SEAT_TIER_LABELS[v.seatTier]?.split(' ')[0] ?? v.seatTier})
                  </span>
                  <span className="rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                    무대 {v.stageWidthM}×{v.stageDepthM}×{v.stageHeightM}m
                  </span>
                  <span className="rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                    {VENUE_TYPE_LABELS[v.venueType] ?? v.venueType}
                  </span>
                </div>
              </div>

              <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between">
                <span className="text-xs text-slate-500">기본 대관료 (회차 기준)</span>
                <span className="text-sm font-extrabold text-slate-900">
                  {formatKrw(v.minBaseFeeKrw)}~
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
