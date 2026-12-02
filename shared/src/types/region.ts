export const REGION_CODES = [
  'CAPITAL',
  'CHUNGCHEONG',
  'HONAM',
  'YEONGNAM',
  'GANGWON_JEJU',
] as const;
export type RegionCode = (typeof REGION_CODES)[number];

export const REGION_LABELS_KO: Record<RegionCode, string> = {
  CAPITAL: '수도권',
  CHUNGCHEONG: '충청권',
  HONAM: '호남권',
  YEONGNAM: '영남권',
  GANGWON_JEJU: '강원/제주권',
};

export interface SubRegionDTO {
  id: number;
  zoneId: number;
  sidoName: string;
  sigunguName: string;
  adminCode: string | null;
  lat: number;
  lng: number;
  isActive: boolean;
}

export interface RegionZoneDTO {
  id: number;
  code: string;
  nameKo: string;
  displayOrder: number;
  centerLat: number;
  centerLng: number;
  isActive: boolean;
}

export interface RegionZoneWithSubRegions extends RegionZoneDTO {
  subRegions: SubRegionDTO[];
}

export interface RegionListResponse {
  regions: RegionZoneWithSubRegions[];
}
