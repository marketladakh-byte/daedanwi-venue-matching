export interface GeocodeResult {
  lat: number;
  lng: number;
  regionCode: string;
  sido: string;
  sigungu: string;
  source: 'EXACT_TABLE' | 'REGION_FALLBACK';
}

interface AddressLookupEntry {
  keywords: string[];
  regionCode: string;
  sido: string;
  sigungu: string;
  lat: number;
  lng: number;
}

const KOREA_ADDRESS_LOOKUP: readonly AddressLookupEntry[] = [
  { keywords: ['종로', '대학로', '세종대로'], regionCode: 'CAPITAL', sido: '서울특별시', sigungu: '종로구', lat: 37.5729, lng: 126.9794 },
  { keywords: ['서초', '남부순환로', '예술의전당'], regionCode: 'CAPITAL', sido: '서울특별시', sigungu: '서초구', lat: 37.4785, lng: 127.0119 },
  { keywords: ['송파', '올림픽로', '잠실'], regionCode: 'CAPITAL', sido: '서울특별시', sigungu: '송파구', lat: 37.515, lng: 127.1255 },
  { keywords: ['마포', '홍대', '서교'], regionCode: 'CAPITAL', sido: '서울특별시', sigungu: '마포구', lat: 37.5505, lng: 126.9454 },
  { keywords: ['인천', '연수', '송도'], regionCode: 'CAPITAL', sido: '인천광역시', sigungu: '연수구', lat: 37.3924, lng: 126.6276 },
  { keywords: ['성남', '분당'], regionCode: 'CAPITAL', sido: '경기도', sigungu: '성남시 분당구', lat: 37.4034, lng: 127.131 },
  { keywords: ['수원', '팔달'], regionCode: 'CAPITAL', sido: '경기도', sigungu: '수원시 팔달구', lat: 37.2636, lng: 127.0324 },
  { keywords: ['청주', '흥덕', '서원'], regionCode: 'CHUNGCHEONG', sido: '충청북도', sigungu: '청주시', lat: 36.6391, lng: 127.4718 },
  { keywords: ['대전', '둔산'], regionCode: 'CHUNGCHEONG', sido: '대전광역시', sigungu: '서구', lat: 36.3665, lng: 127.3842 },
  { keywords: ['세종', '나성'], regionCode: 'CHUNGCHEONG', sido: '세종특별자치시', sigungu: '나성동', lat: 36.4859, lng: 127.2587 },
  { keywords: ['천안'], regionCode: 'CHUNGCHEONG', sido: '충청남도', sigungu: '천안시 동남구', lat: 36.7745, lng: 127.2241 },
  { keywords: ['광주', '아시아문화', '금남로'], regionCode: 'HONAM', sido: '광주광역시', sigungu: '동구', lat: 35.1469, lng: 126.9203 },
  { keywords: ['전주', '덕진'], regionCode: 'HONAM', sido: '전북특별자치도', sigungu: '전주시 덕진구', lat: 35.8548, lng: 127.1436 },
  { keywords: ['여수'], regionCode: 'HONAM', sido: '전라남도', sigungu: '여수시', lat: 34.7574, lng: 127.6512 },
  { keywords: ['순천'], regionCode: 'HONAM', sido: '전라남도', sigungu: '순천시', lat: 34.9602, lng: 127.4932 },
  { keywords: ['부산', '해운대', '센텀'], regionCode: 'YEONGNAM', sido: '부산광역시', sigungu: '해운대구', lat: 35.1711, lng: 129.1271 },
  { keywords: ['부산', '대연', '남구'], regionCode: 'YEONGNAM', sido: '부산광역시', sigungu: '남구', lat: 35.1286, lng: 129.0937 },
  { keywords: ['대구', '수성'], regionCode: 'YEONGNAM', sido: '대구광역시', sigungu: '수성구', lat: 35.8266, lng: 128.6368 },
  { keywords: ['울산'], regionCode: 'YEONGNAM', sido: '울산광역시', sigungu: '남구', lat: 35.5372, lng: 129.327 },
  { keywords: ['경주'], regionCode: 'YEONGNAM', sido: '경상북도', sigungu: '경주시', lat: 35.862, lng: 129.2055 },
  { keywords: ['창원'], regionCode: 'YEONGNAM', sido: '경상남도', sigungu: '창원시 의창구', lat: 35.2241, lng: 128.6852 },
  { keywords: ['춘천'], regionCode: 'GANGWON_JEJU', sido: '강원특별자치도', sigungu: '춘천시', lat: 37.8685, lng: 127.7219 },
  { keywords: ['강릉'], regionCode: 'GANGWON_JEJU', sido: '강원특별자치도', sigungu: '강릉시', lat: 37.7751, lng: 128.8944 },
  { keywords: ['원주'], regionCode: 'GANGWON_JEJU', sido: '강원특별자치도', sigungu: '원주시', lat: 37.3389, lng: 127.9437 },
  { keywords: ['서귀포'], regionCode: 'GANGWON_JEJU', sido: '제주특별자치도', sigungu: '서귀포시', lat: 33.2557, lng: 126.5515 },
  { keywords: ['제주'], regionCode: 'GANGWON_JEJU', sido: '제주특별자치도', sigungu: '제주시', lat: 33.481, lng: 126.5123 },
];

export const REGION_BOUNDS: Record<string, { neLat: number; neLng: number; swLat: number; swLng: number }> = {
  CAPITAL: { neLat: 38.3, neLng: 127.9, swLat: 36.9, swLng: 126.3 },
  CHUNGCHEONG: { neLat: 37.2, neLng: 128.4, swLat: 35.9, swLng: 126.1 },
  HONAM: { neLat: 36.2, neLng: 127.9, swLat: 34.1, swLng: 125.8 },
  YEONGNAM: { neLat: 37.2, neLng: 129.6, swLat: 34.7, swLng: 127.6 },
  GANGWON_JEJU: { neLat: 38.6, neLng: 129.4, swLat: 33.1, swLng: 126.1 },
};

export interface MapAdapter {
  geocodeKoreanAddress(roadAddress: string, fallbackRegionCode?: string): GeocodeResult;
}

export class SandboxKoreaMapAdapter implements MapAdapter {
  geocodeKoreanAddress(roadAddress: string, fallbackRegionCode = 'CAPITAL'): GeocodeResult {
    const normalized = roadAddress.trim();
    for (const entry of KOREA_ADDRESS_LOOKUP) {
      if (entry.keywords.some((kw) => normalized.includes(kw))) {
        return {
          lat: entry.lat,
          lng: entry.lng,
          regionCode: entry.regionCode,
          sido: entry.sido,
          sigungu: entry.sigungu,
          source: 'EXACT_TABLE',
        };
      }
    }

    const byRegion = KOREA_ADDRESS_LOOKUP.find((e) => e.regionCode === fallbackRegionCode);
    const chosen = byRegion ?? KOREA_ADDRESS_LOOKUP[0];
    return {
      lat: chosen.lat,
      lng: chosen.lng,
      regionCode: chosen.regionCode,
      sido: chosen.sido,
      sigungu: chosen.sigungu,
      source: 'REGION_FALLBACK',
    };
  }
}
