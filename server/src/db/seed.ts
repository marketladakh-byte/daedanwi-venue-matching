import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addCalendarDays,
  addKoreanBusinessDays,
  calculateBookingPrice,
  expandTimeSlot,
  getTodayKst,
  type AncillaryFeeCategory,
  type AncillaryUnitType,
  type DayType,
  type SeatTier,
  type StageType,
  type TimeSlot,
  type VenueBaseRateDTO,
  type VenueType,
} from '@venue/shared';
import { loadConfig } from '../config/env.js';
import {
  closeDatabase,
  createDatabase,
  runInImmediateTransaction,
  type DbInstance,
} from './connection.js';
import { encryptField, encryptNullable } from '../security/crypto.js';
import { hashPasswordSync } from '../security/password.js';

export interface SeedOptions {
  /** Anchor KST date (YYYY-MM-DD). Defaults to current KST date. */
  referenceDate?: string;
  /** Optional AES-256-GCM encryption key override. Defaults to config.ENCRYPTION_KEY. */
  encryptionKey?: string | Buffer;
}

export interface SeedSummary {
  regionZones: number;
  subRegions: number;
  users: number;
  venues: number;
  baseRates: number;
  ancillaryFees: number;
  krHolidays: number;
  scheduleSlots: number;
  bookings: number;
  confirmedLocks: number;
  dailyViews: number;
  tourPlans: number;
  notifications: number;
  csInquiries: number;
}

interface RegionZoneSeed {
  id: number;
  code: string;
  nameKo: string;
  displayOrder: number;
  centerLat: number;
  centerLng: number;
}

interface SubRegionSeed {
  id: number;
  zoneId: number;
  sidoName: string;
  sigunguName: string;
  adminCode: string;
  lat: number;
  lng: number;
}

interface UserSeed {
  id: number;
  email: string;
  name: string;
  role: 'PLANNER' | 'PARTNER' | 'ADMIN';
  organization: string;
  partnerApprovalStatus: 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED';
  phone: string;
  businessRegNo: string | null;
}

interface VenueSeed {
  id: number;
  partnerId: number;
  regionZoneId: number;
  subRegionId: number;
  nameKo: string;
  nameEn: string;
  roadAddress: string;
  detailAddress: string;
  lat: number;
  lng: number;
  venueType: VenueType;
  genres: string[];
  description: string;
  totalSeats: number;
  seatTier: SeatTier;
  seatFloorBreakdown: Record<string, number>;
  wheelchairSeats: number;
  stageType: StageType;
  stageWidthM: number;
  stageDepthM: number;
  stageHeightM: number;
  battenCount: number;
  allowLateNightWork: boolean;
  allowConfetti?: boolean;
  omitOptionalLoading?: boolean;
  priceMultiplier?: number;
}

interface HolidaySeed {
  date: string;
  name: string;
  year: number;
  isSubstitute: 0 | 1;
}

const REGION_ZONES: readonly RegionZoneSeed[] = [
  { id: 1, code: 'CAPITAL', nameKo: '수도권', displayOrder: 1, centerLat: 37.5665, centerLng: 126.978 },
  { id: 2, code: 'CHUNGCHEONG', nameKo: '충청권', displayOrder: 2, centerLat: 36.5, centerLng: 127.35 },
  { id: 3, code: 'HONAM', nameKo: '호남권', displayOrder: 3, centerLat: 35.45, centerLng: 126.95 },
  { id: 4, code: 'YEONGNAM', nameKo: '영남권', displayOrder: 4, centerLat: 35.55, centerLng: 128.75 },
  { id: 5, code: 'GANGWON_JEJU', nameKo: '강원/제주권', displayOrder: 5, centerLat: 37.55, centerLng: 128.2 },
];

const SUB_REGIONS: readonly SubRegionSeed[] = [
  { id: 1, zoneId: 1, sidoName: '서울특별시', sigunguName: '종로구', adminCode: '11110', lat: 37.5729, lng: 126.9794 },
  { id: 2, zoneId: 1, sidoName: '서울특별시', sigunguName: '서초구', adminCode: '11650', lat: 37.4785, lng: 127.0119 },
  { id: 3, zoneId: 1, sidoName: '서울특별시', sigunguName: '송파구', adminCode: '11710', lat: 37.515, lng: 127.1255 },
  { id: 4, zoneId: 1, sidoName: '서울특별시', sigunguName: '마포구', adminCode: '11440', lat: 37.5505, lng: 126.9454 },
  { id: 5, zoneId: 1, sidoName: '인천광역시', sigunguName: '연수구', adminCode: '28185', lat: 37.3924, lng: 126.6276 },
  { id: 6, zoneId: 1, sidoName: '경기도', sigunguName: '성남시 분당구', adminCode: '41135', lat: 37.4034, lng: 127.131 },
  { id: 7, zoneId: 1, sidoName: '경기도', sigunguName: '수원시 팔달구', adminCode: '41115', lat: 37.2636, lng: 127.0324 },
  { id: 8, zoneId: 2, sidoName: '충청북도', sigunguName: '청주시', adminCode: '43110', lat: 36.6391, lng: 127.4718 },
  { id: 9, zoneId: 2, sidoName: '대전광역시', sigunguName: '서구', adminCode: '30170', lat: 36.3665, lng: 127.3842 },
  { id: 10, zoneId: 2, sidoName: '세종특별자치시', sigunguName: '나성동', adminCode: '36110', lat: 36.4859, lng: 127.2587 },
  { id: 11, zoneId: 2, sidoName: '충청남도', sigunguName: '천안시 동남구', adminCode: '44131', lat: 36.7745, lng: 127.2241 },
  { id: 12, zoneId: 3, sidoName: '광주광역시', sigunguName: '동구', adminCode: '29110', lat: 35.1469, lng: 126.9203 },
  { id: 13, zoneId: 3, sidoName: '광주광역시', sigunguName: '북구', adminCode: '29170', lat: 35.1806, lng: 126.8797 },
  { id: 14, zoneId: 3, sidoName: '전북특별자치도', sigunguName: '전주시 덕진구', adminCode: '52113', lat: 35.8548, lng: 127.1436 },
  { id: 15, zoneId: 3, sidoName: '전라남도', sigunguName: '여수시', adminCode: '46130', lat: 34.7574, lng: 127.6512 },
  { id: 16, zoneId: 3, sidoName: '전라남도', sigunguName: '순천시', adminCode: '46150', lat: 34.9602, lng: 127.4932 },
  { id: 17, zoneId: 4, sidoName: '부산광역시', sigunguName: '남구', adminCode: '26290', lat: 35.1286, lng: 129.0937 },
  { id: 18, zoneId: 4, sidoName: '부산광역시', sigunguName: '해운대구', adminCode: '26350', lat: 35.1711, lng: 129.1271 },
  { id: 19, zoneId: 4, sidoName: '대구광역시', sigunguName: '수성구', adminCode: '27260', lat: 35.8266, lng: 128.6368 },
  { id: 20, zoneId: 4, sidoName: '울산광역시', sigunguName: '남구', adminCode: '31140', lat: 35.5372, lng: 129.327 },
  { id: 21, zoneId: 4, sidoName: '경상북도', sigunguName: '경주시', adminCode: '47130', lat: 35.862, lng: 129.2055 },
  { id: 22, zoneId: 4, sidoName: '경상남도', sigunguName: '창원시 의창구', adminCode: '48121', lat: 35.2241, lng: 128.6852 },
  { id: 23, zoneId: 5, sidoName: '강원특별자치도', sigunguName: '춘천시', adminCode: '51110', lat: 37.8685, lng: 127.7219 },
  { id: 24, zoneId: 5, sidoName: '강원특별자치도', sigunguName: '강릉시', adminCode: '51150', lat: 37.7751, lng: 128.8944 },
  { id: 25, zoneId: 5, sidoName: '강원특별자치도', sigunguName: '원주시', adminCode: '51130', lat: 37.3389, lng: 127.9437 },
  { id: 26, zoneId: 5, sidoName: '제주특별자치도', sigunguName: '제주시', adminCode: '50110', lat: 33.481, lng: 126.5123 },
  { id: 27, zoneId: 5, sidoName: '제주특별자치도', sigunguName: '서귀포시', adminCode: '50130', lat: 33.2557, lng: 126.5515 },
];

const DEMO_USERS: readonly UserSeed[] = [
  {
    id: 1,
    email: 'planner1@demo.kr',
    name: '김기획',
    role: 'PLANNER',
    organization: '서울문화기획',
    partnerApprovalStatus: 'NONE',
    phone: '010-2100-1001',
    businessRegNo: '101-81-10001',
  },
  {
    id: 2,
    email: 'planner2@demo.kr',
    name: '이투어',
    role: 'PLANNER',
    organization: '전국투어프로덕션',
    partnerApprovalStatus: 'NONE',
    phone: '010-2100-1002',
    businessRegNo: '102-81-20002',
  },
  {
    id: 3,
    email: 'partner1@demo.kr',
    name: '박운영',
    role: 'PARTNER',
    organization: '중부권공연장운영본부',
    partnerApprovalStatus: 'APPROVED',
    phone: '010-3100-2001',
    businessRegNo: '301-82-30001',
  },
  {
    id: 4,
    email: 'partner2@demo.kr',
    name: '최관장',
    role: 'PARTNER',
    organization: '남부강원제주공연장연합',
    partnerApprovalStatus: 'APPROVED',
    phone: '010-3100-2002',
    businessRegNo: '601-82-40002',
  },
  {
    id: 5,
    email: 'partner_pending@demo.kr',
    name: '정입점',
    role: 'PARTNER',
    organization: '신규아트홀주식회사',
    partnerApprovalStatus: 'PENDING',
    phone: '010-3100-2003',
    businessRegNo: '401-86-50003',
  },
  {
    id: 6,
    email: 'admin@demo.kr',
    name: '강관리',
    role: 'ADMIN',
    organization: '전국공연장매칭운영팀',
    partnerApprovalStatus: 'NONE',
    phone: '010-9000-0001',
    businessRegNo: null,
  },
];

const VENUES: readonly VenueSeed[] = [
  // CAPITAL (4 venues: 2 LARGE, 1 MEDIUM, 1 SMALL)
  {
    id: 1,
    partnerId: 3,
    regionZoneId: 1,
    subRegionId: 1,
    nameKo: '세종문화회관 대극장',
    nameEn: 'Sejong Center Grand Theater',
    roadAddress: '서울특별시 종로구 세종대로 175',
    detailAddress: '대극장동',
    lat: 37.5726,
    lng: 126.9756,
    venueType: 'ARTS_CENTER',
    genres: ['뮤지컬', '오페라', '클래식', '무용', '콘서트'],
    description: '대한민국을 대표하는 초대형 복합 공연장으로 대형 뮤지컬·오페라·관현악 투어에 최적화되어 있습니다.',
    totalSeats: 3022,
    seatTier: 'LARGE',
    seatFloorBreakdown: { '1층': 1356, '2층': 920, '3층': 746 },
    wheelchairSeats: 30,
    stageType: 'PROSCENIUM',
    stageWidthM: 22.0,
    stageDepthM: 24.0,
    stageHeightM: 28.0,
    battenCount: 72,
    allowLateNightWork: true,
    allowConfetti: true,
    priceMultiplier: 1.6,
  },
  {
    id: 2,
    partnerId: 3,
    regionZoneId: 1,
    subRegionId: 5,
    nameKo: '아트센터인천 콘서트홀',
    nameEn: 'Art Center Incheon Concert Hall',
    roadAddress: '인천광역시 연수구 아트센터대로 222',
    detailAddress: '콘서트홀',
    lat: 37.3924,
    lng: 126.6276,
    venueType: 'CONCERT_HALL',
    genres: ['클래식', '오케스트라', '합창', '독주회'],
    description: '빈야드 스타일 음향 설계가 적용된 수도권 서부 대표 클래식 전용 콘서트홀입니다.',
    totalSeats: 1727,
    seatTier: 'LARGE',
    seatFloorBreakdown: { '1층': 850, '2층': 527, '3층': 350 },
    wheelchairSeats: 18,
    stageType: 'CONCERT_PLATFORM',
    stageWidthM: 20.0,
    stageDepthM: 15.0,
    stageHeightM: 24.0,
    battenCount: 24,
    allowLateNightWork: false,
    priceMultiplier: 1.2,
  },
  {
    id: 3,
    partnerId: 3,
    regionZoneId: 1,
    subRegionId: 4,
    nameKo: '마포아트센터 아트홀 맥',
    nameEn: 'Mapo Arts Center Art Hall Mac',
    roadAddress: '서울특별시 마포구 대흥로20길 28',
    detailAddress: '아트홀 맥',
    lat: 37.5505,
    lng: 126.9454,
    venueType: 'PUBLIC',
    genres: ['뮤지컬', '연극', '콘서트', '클래식'],
    description: '최신 음향·조명 시스템으로 리모델링된 서울 서북권 중규모 공공 공연장입니다.',
    totalSeats: 733,
    seatTier: 'MEDIUM',
    seatFloorBreakdown: { '1층': 521, '2층': 212 },
    wheelchairSeats: 8,
    stageType: 'PROSCENIUM',
    stageWidthM: 14.5,
    stageDepthM: 13.0,
    stageHeightM: 18.0,
    battenCount: 38,
    allowLateNightWork: true,
  },
  {
    id: 4,
    partnerId: 3,
    regionZoneId: 1,
    subRegionId: 1,
    nameKo: '대학로 아르코예술극장 소극장',
    nameEn: 'Daehakro ARKO Arts Theater Small Hall',
    roadAddress: '서울특별시 종로구 대학로8길 7',
    detailAddress: '소극장',
    lat: 37.5818,
    lng: 127.0029,
    venueType: 'DAEHAKRO_SMALL',
    genres: ['연극', '무용', '실험극', '소극장 뮤지컬'],
    description: '대학로 중심부에 위치한 블랙박스형 소극장으로 유연한 객석 및 무대 구성이 가능합니다.',
    totalSeats: 180,
    seatTier: 'SMALL',
    seatFloorBreakdown: { '1층': 180 },
    wheelchairSeats: 4,
    stageType: 'BLACK_BOX',
    stageWidthM: 10.0,
    stageDepthM: 10.0,
    stageHeightM: 8.5,
    battenCount: 16,
    allowLateNightWork: false,
    omitOptionalLoading: true,
  },

  // CHUNGCHEONG (4 venues: 2 LARGE, 1 MEDIUM, 1 SMALL — #5 is Appendix 1 verbatim!)
  {
    id: 5,
    partnerId: 3,
    regionZoneId: 2,
    subRegionId: 8,
    nameKo: '청주예술의전당 대공연장',
    nameEn: 'Cheongju Arts Center Grand Hall',
    roadAddress: '충청북도 청주시 서원구 흥덕로 69',
    detailAddress: '대공연장',
    lat: 36.6391,
    lng: 127.4718,
    venueType: 'ARTS_CENTER',
    genres: ['클래식', '뮤지컬', '오페라', '무용', '국악'],
    description: '충청권을 대표하는 종합 문화예술회관 대공연장으로 전국 투어 공연의 핵심 거점입니다.',
    totalSeats: 1493,
    seatTier: 'LARGE',
    seatFloorBreakdown: { '1층': 980, '2층': 513 },
    wheelchairSeats: 16,
    stageType: 'PROSCENIUM',
    stageWidthM: 18.0,
    stageDepthM: 16.0,
    stageHeightM: 22.0,
    battenCount: 56,
    allowLateNightWork: true,
  },
  {
    id: 6,
    partnerId: 3,
    regionZoneId: 2,
    subRegionId: 9,
    nameKo: '대전예술의전당 앙상블홀',
    nameEn: 'Daejeon Arts Center Ensemble Hall',
    roadAddress: '대전광역시 서구 둔산대로 135',
    detailAddress: '앙상블홀',
    lat: 36.3665,
    lng: 127.3842,
    venueType: 'CONCERT_HALL',
    genres: ['클래식', '실내악', '연극', '독주회'],
    description: '우수한 잔향 특성과 쾌적한 관객 동선을 갖춘 중부권 대표 중극장입니다.',
    totalSeats: 643,
    seatTier: 'MEDIUM',
    seatFloorBreakdown: { '1층': 451, '2층': 192 },
    wheelchairSeats: 8,
    stageType: 'PROSCENIUM',
    stageWidthM: 14.0,
    stageDepthM: 12.0,
    stageHeightM: 16.5,
    battenCount: 32,
    allowLateNightWork: false,
  },
  {
    id: 7,
    partnerId: 3,
    regionZoneId: 2,
    subRegionId: 10,
    nameKo: '세종예술의전당 대공연장',
    nameEn: 'Sejong Arts Center Main Hall',
    roadAddress: '세종특별자치시 국립박물관로 21',
    detailAddress: '대공연장',
    lat: 36.4859,
    lng: 127.2587,
    venueType: 'ARTS_CENTER',
    genres: ['뮤지컬', '클래식', '오페라', '콘서트'],
    description: '최신 무대 기계 설비와 대형 화물 반입 인프라를 갖춘 신축 대공연장입니다.',
    totalSeats: 1071,
    seatTier: 'LARGE',
    seatFloorBreakdown: { '1층': 703, '2층': 368 },
    wheelchairSeats: 12,
    stageType: 'PROSCENIUM',
    stageWidthM: 17.5,
    stageDepthM: 15.5,
    stageHeightM: 21.0,
    battenCount: 48,
    allowLateNightWork: true,
  },
  {
    id: 8,
    partnerId: 3,
    regionZoneId: 2,
    subRegionId: 11,
    nameKo: '천안예술의전당 소공연장',
    nameEn: 'Cheonan Arts Center Small Hall',
    roadAddress: '충청남도 천안시 동남구 성남면 종합휴양지로 185',
    detailAddress: '소공연장',
    lat: 36.7745,
    lng: 127.2241,
    venueType: 'PUBLIC',
    genres: ['연극', '실내악', '어린이공연', '국악'],
    description: '무대와 객석 간 친밀도가 높은 충남 북부권 공공 소공연장입니다.',
    totalSeats: 280,
    seatTier: 'SMALL',
    seatFloorBreakdown: { '1층': 280 },
    wheelchairSeats: 4,
    stageType: 'PROSCENIUM',
    stageWidthM: 11.0,
    stageDepthM: 9.5,
    stageHeightM: 11.0,
    battenCount: 20,
    allowLateNightWork: false,
  },

  // HONAM (4 venues: 2 LARGE, 1 MEDIUM, 1 SMALL)
  {
    id: 9,
    partnerId: 4,
    regionZoneId: 3,
    subRegionId: 13,
    nameKo: '광주예술의전당 대극장',
    nameEn: 'Gwangju Arts Center Grand Theater',
    roadAddress: '광주광역시 북구 북문대로 60',
    detailAddress: '대극장',
    lat: 35.1806,
    lng: 126.8797,
    venueType: 'ARTS_CENTER',
    genres: ['뮤지컬', '오페라', '클래식', '국악', '무용'],
    description: '호남권 최대 규모급 공공 문화예술 공연장으로 대형 투어 제작에 적합합니다.',
    totalSeats: 1526,
    seatTier: 'LARGE',
    seatFloorBreakdown: { '1층': 1020, '2층': 506 },
    wheelchairSeats: 16,
    stageType: 'PROSCENIUM',
    stageWidthM: 18.5,
    stageDepthM: 16.5,
    stageHeightM: 23.0,
    battenCount: 54,
    allowLateNightWork: true,
  },
  {
    id: 10,
    partnerId: 4,
    regionZoneId: 3,
    subRegionId: 14,
    nameKo: '한국소리문화의전당 모악당',
    nameEn: 'Sori Arts Center Moak Hall',
    roadAddress: '전북특별자치도 전주시 덕진구 소리로 31',
    detailAddress: '모악당',
    lat: 35.8548,
    lng: 127.1436,
    venueType: 'ARTS_CENTER',
    genres: ['뮤지컬', '콘서트', '클래식', '국악'],
    description: '2,000석 이상 규모를 자랑하는 전북권 대표 복합 대극장입니다.',
    totalSeats: 2037,
    seatTier: 'LARGE',
    seatFloorBreakdown: { '1층': 1150, '2층': 537, '3층': 350 },
    wheelchairSeats: 20,
    stageType: 'PROSCENIUM',
    stageWidthM: 20.0,
    stageDepthM: 18.0,
    stageHeightM: 25.0,
    battenCount: 60,
    allowLateNightWork: true,
    priceMultiplier: 1.2,
  },
  {
    id: 11,
    partnerId: 4,
    regionZoneId: 3,
    subRegionId: 15,
    nameKo: 'GS칼텍스 예울마루 소극장',
    nameEn: 'GS Caltex Yeulmaru Chamber Hall',
    roadAddress: '전라남도 여수시 예울마루로 100',
    detailAddress: '소극장',
    lat: 34.7574,
    lng: 127.6512,
    venueType: 'PRIVATE',
    genres: ['연극', '실내악', '재즈', '소극장 뮤지컬'],
    description: '여수 해안 조망과 정교한 실내 음향을 갖춘 민간 운영 중규모 공연장입니다.',
    totalSeats: 302,
    seatTier: 'MEDIUM',
    seatFloorBreakdown: { '1층': 302 },
    wheelchairSeats: 4,
    stageType: 'PROSCENIUM',
    stageWidthM: 12.5,
    stageDepthM: 10.5,
    stageHeightM: 13.0,
    battenCount: 26,
    allowLateNightWork: false,
  },
  {
    id: 12,
    partnerId: 4,
    regionZoneId: 3,
    subRegionId: 12,
    nameKo: '국립아시아문화전당 극장2',
    nameEn: 'Asia Culture Center Theater 2',
    roadAddress: '광주광역시 동구 문화전당로 38',
    detailAddress: '예술극장 극장2',
    lat: 35.1469,
    lng: 126.9203,
    venueType: 'MULTI_PURPOSE',
    genres: ['현대무용', '연극', '다원예술', '미디어퍼포먼스'],
    description: '가변형 객석과 최첨단 영상·음향 인프라를 갖춘 실험 공연 특화 블랙박스 극장입니다.',
    totalSeats: 240,
    seatTier: 'SMALL',
    seatFloorBreakdown: { '1층': 240 },
    wheelchairSeats: 6,
    stageType: 'BLACK_BOX',
    stageWidthM: 13.0,
    stageDepthM: 12.0,
    stageHeightM: 10.5,
    battenCount: 22,
    allowLateNightWork: true,
  },

  // YEONGNAM (4 venues: 2 LARGE, 1 MEDIUM, 1 SMALL)
  {
    id: 13,
    partnerId: 4,
    regionZoneId: 4,
    subRegionId: 17,
    nameKo: '부산문화회관 대극장',
    nameEn: 'Busan Cultural Center Grand Theater',
    roadAddress: '부산광역시 남구 유엔평화로76번길 1',
    detailAddress: '대극장',
    lat: 35.1286,
    lng: 129.0937,
    venueType: 'ARTS_CENTER',
    genres: ['클래식', '오페라', '뮤지컬', '무용', '국악'],
    description: '부산·경남권을 대표하는 공공 대극장으로 대형 오케스트라 및 뮤지컬 투어에 적합합니다.',
    totalSeats: 1403,
    seatTier: 'LARGE',
    seatFloorBreakdown: { '1층': 920, '2층': 483 },
    wheelchairSeats: 16,
    stageType: 'PROSCENIUM',
    stageWidthM: 18.0,
    stageDepthM: 17.0,
    stageHeightM: 22.5,
    battenCount: 52,
    allowLateNightWork: true,
  },
  {
    id: 14,
    partnerId: 4,
    regionZoneId: 4,
    subRegionId: 19,
    nameKo: '대구수성아트피아 대극장',
    nameEn: 'Suseong Artpia Grand Hall',
    roadAddress: '대구광역시 수성구 무학로 180',
    detailAddress: '대극장',
    lat: 35.8266,
    lng: 128.6368,
    venueType: 'ARTS_CENTER',
    genres: ['클래식', '뮤지컬', '오페라', '발레'],
    description: '대구 수성구 소재 최신 리모델링 대극장으로 탁월한 시야와 음향 밸런스를 제공합니다.',
    totalSeats: 1147,
    seatTier: 'LARGE',
    seatFloorBreakdown: { '1층': 760, '2층': 387 },
    wheelchairSeats: 14,
    stageType: 'PROSCENIUM',
    stageWidthM: 17.0,
    stageDepthM: 15.0,
    stageHeightM: 21.0,
    battenCount: 46,
    allowLateNightWork: false,
  },
  {
    id: 15,
    partnerId: 4,
    regionZoneId: 4,
    subRegionId: 18,
    nameKo: '영화의전당 하늘연극장',
    nameEn: 'Busan Cinema Center Haneulyeon Theater',
    roadAddress: '부산광역시 해운대구 수영강변대로 120',
    detailAddress: '하늘연극장',
    lat: 35.1711,
    lng: 129.1271,
    venueType: 'MULTI_PURPOSE',
    genres: ['뮤지컬', '콘서트', '연극', '영상복합공연'],
    description: '해운대 센텀시티에 위치한 다목적 중극장으로 콘서트 및 영화음악 라이브에 특화되어 있습니다.',
    totalSeats: 841,
    seatTier: 'MEDIUM',
    seatFloorBreakdown: { '1층': 565, '2층': 276 },
    wheelchairSeats: 10,
    stageType: 'PROSCENIUM',
    stageWidthM: 15.5,
    stageDepthM: 13.5,
    stageHeightM: 18.5,
    battenCount: 40,
    allowLateNightWork: true,
    allowConfetti: true,
  },
  {
    id: 16,
    partnerId: 4,
    regionZoneId: 4,
    subRegionId: 20,
    nameKo: '울산문화예술회관 소공연장',
    nameEn: 'Ulsan Culture & Arts Center Small Hall',
    roadAddress: '울산광역시 남구 번영로 200',
    detailAddress: '소공연장',
    lat: 35.5372,
    lng: 129.327,
    venueType: 'PUBLIC',
    genres: ['연극', '실내악', '독주회', '국악'],
    description: '울산 도심 접근성이 뛰어난 공공 소공연장으로 실내악 및 연극 공연에 적합합니다.',
    totalSeats: 256,
    seatTier: 'SMALL',
    seatFloorBreakdown: { '1층': 256 },
    wheelchairSeats: 4,
    stageType: 'PROSCENIUM',
    stageWidthM: 10.5,
    stageDepthM: 9.0,
    stageHeightM: 11.5,
    battenCount: 18,
    allowLateNightWork: false,
  },

  // GANGWON_JEJU (4 venues: 2 LARGE, 1 MEDIUM, 1 SMALL)
  {
    id: 17,
    partnerId: 4,
    regionZoneId: 5,
    subRegionId: 24,
    nameKo: '강릉아트센터 사임당홀',
    nameEn: 'Gangneung Arts Center Saimdang Hall',
    roadAddress: '강원특별자치도 강릉시 종합운동장길 84',
    detailAddress: '사임당홀',
    lat: 37.7751,
    lng: 128.8944,
    venueType: 'ARTS_CENTER',
    genres: ['클래식', '뮤지컬', '오페라', '콘서트'],
    description: '동해안 권역 최대 규모 현대식 대극장으로 국제 음악제 및 전국 투어 공연을 유치합니다.',
    totalSeats: 1005,
    seatTier: 'LARGE',
    seatFloorBreakdown: { '1층': 665, '2층': 340 },
    wheelchairSeats: 12,
    stageType: 'PROSCENIUM',
    stageWidthM: 16.5,
    stageDepthM: 15.0,
    stageHeightM: 20.0,
    battenCount: 44,
    allowLateNightWork: true,
  },
  {
    id: 18,
    partnerId: 4,
    regionZoneId: 5,
    subRegionId: 26,
    nameKo: '제주아트센터 대극장',
    nameEn: 'Jeju Arts Center Grand Theater',
    roadAddress: '제주특별자치도 제주시 오남로 231',
    detailAddress: '대극장',
    lat: 33.481,
    lng: 126.5123,
    venueType: 'ARTS_CENTER',
    genres: ['클래식', '뮤지컬', '콘서트', '무용'],
    description: '제주특별자치도 대표 대극장으로 도내 대형 기획공연 및 전국 투어 피날레 무대로 활용됩니다.',
    totalSeats: 1184,
    seatTier: 'LARGE',
    seatFloorBreakdown: { '1층': 794, '2층': 390 },
    wheelchairSeats: 14,
    stageType: 'PROSCENIUM',
    stageWidthM: 17.0,
    stageDepthM: 15.5,
    stageHeightM: 20.5,
    battenCount: 46,
    allowLateNightWork: false,
  },
  {
    id: 19,
    partnerId: 4,
    regionZoneId: 5,
    subRegionId: 27,
    nameKo: '서귀포예술의전당 대극장',
    nameEn: 'Seogwipo Arts Center Main Hall',
    roadAddress: '제주특별자치도 서귀포시 태평로 270',
    detailAddress: '대극장',
    lat: 33.2557,
    lng: 126.5515,
    venueType: 'PUBLIC',
    genres: ['클래식', '오페라', '연극', '국악'],
    description: '제주 남부권 문화 중심지로 음향 반사판과 오케스트라 피트를 완비한 중대형 공연장입니다.',
    totalSeats: 802,
    seatTier: 'MEDIUM',
    seatFloorBreakdown: { '1층': 542, '2층': 260 },
    wheelchairSeats: 10,
    stageType: 'PROSCENIUM',
    stageWidthM: 15.0,
    stageDepthM: 13.0,
    stageHeightM: 18.0,
    battenCount: 36,
    allowLateNightWork: false,
  },
  {
    id: 20,
    partnerId: 4,
    regionZoneId: 5,
    subRegionId: 23,
    nameKo: '춘천문화예술회관 소극장',
    nameEn: 'Chuncheon Culture & Arts Center Small Theater',
    roadAddress: '강원특별자치도 춘천시 효자상길5번길 13',
    detailAddress: '소극장',
    lat: 37.8685,
    lng: 127.7219,
    venueType: 'PUBLIC',
    genres: ['연극', '인형극', '실내악', '어린이공연'],
    description: '춘천 지역 연극 및 소규모 음악회 중심의 공공 소극장입니다.',
    totalSeats: 220,
    seatTier: 'SMALL',
    seatFloorBreakdown: { '1층': 220 },
    wheelchairSeats: 4,
    stageType: 'PROSCENIUM',
    stageWidthM: 10.0,
    stageDepthM: 8.5,
    stageHeightM: 10.0,
    battenCount: 16,
    allowLateNightWork: false,
    omitOptionalLoading: true,
  },
];

const KR_HOLIDAYS: readonly HolidaySeed[] = [
  // 2025 (18 rows)
  { date: '2025-01-01', name: '신정', year: 2025, isSubstitute: 0 },
  { date: '2025-01-27', name: '설날 임시공휴일', year: 2025, isSubstitute: 1 },
  { date: '2025-01-28', name: '설날 연휴', year: 2025, isSubstitute: 0 },
  { date: '2025-01-29', name: '설날', year: 2025, isSubstitute: 0 },
  { date: '2025-01-30', name: '설날 연휴', year: 2025, isSubstitute: 0 },
  { date: '2025-03-01', name: '삼일절', year: 2025, isSubstitute: 0 },
  { date: '2025-03-03', name: '대체공휴일(삼일절)', year: 2025, isSubstitute: 1 },
  { date: '2025-05-05', name: '어린이날·부처님오신날', year: 2025, isSubstitute: 0 },
  { date: '2025-05-06', name: '대체공휴일(어린이날·부처님오신날)', year: 2025, isSubstitute: 1 },
  { date: '2025-06-06', name: '현충일', year: 2025, isSubstitute: 0 },
  { date: '2025-08-15', name: '광복절', year: 2025, isSubstitute: 0 },
  { date: '2025-10-03', name: '개천절', year: 2025, isSubstitute: 0 },
  { date: '2025-10-05', name: '추석 연휴', year: 2025, isSubstitute: 0 },
  { date: '2025-10-06', name: '추석', year: 2025, isSubstitute: 0 },
  { date: '2025-10-07', name: '추석 연휴', year: 2025, isSubstitute: 0 },
  { date: '2025-10-08', name: '대체공휴일(추석)', year: 2025, isSubstitute: 1 },
  { date: '2025-10-09', name: '한글날', year: 2025, isSubstitute: 0 },
  { date: '2025-12-25', name: '기독탄신일(성탄절)', year: 2025, isSubstitute: 0 },

  // 2026 (20 rows)
  { date: '2026-01-01', name: '신정', year: 2026, isSubstitute: 0 },
  { date: '2026-02-16', name: '설날 연휴', year: 2026, isSubstitute: 0 },
  { date: '2026-02-17', name: '설날', year: 2026, isSubstitute: 0 },
  { date: '2026-02-18', name: '설날 연휴', year: 2026, isSubstitute: 0 },
  { date: '2026-03-01', name: '삼일절', year: 2026, isSubstitute: 0 },
  { date: '2026-03-02', name: '대체공휴일(삼일절)', year: 2026, isSubstitute: 1 },
  { date: '2026-05-05', name: '어린이날', year: 2026, isSubstitute: 0 },
  { date: '2026-05-24', name: '부처님오신날', year: 2026, isSubstitute: 0 },
  { date: '2026-05-25', name: '대체공휴일(부처님오신날)', year: 2026, isSubstitute: 1 },
  { date: '2026-06-03', name: '제9회 전국동시지방선거일', year: 2026, isSubstitute: 0 },
  { date: '2026-06-06', name: '현충일', year: 2026, isSubstitute: 0 },
  { date: '2026-08-15', name: '광복절', year: 2026, isSubstitute: 0 },
  { date: '2026-08-17', name: '대체공휴일(광복절)', year: 2026, isSubstitute: 1 },
  { date: '2026-09-24', name: '추석 연휴', year: 2026, isSubstitute: 0 },
  { date: '2026-09-25', name: '추석', year: 2026, isSubstitute: 0 },
  { date: '2026-09-26', name: '추석 연휴', year: 2026, isSubstitute: 0 },
  { date: '2026-10-03', name: '개천절', year: 2026, isSubstitute: 0 },
  { date: '2026-10-05', name: '대체공휴일(개천절)', year: 2026, isSubstitute: 1 },
  { date: '2026-10-09', name: '한글날', year: 2026, isSubstitute: 0 },
  { date: '2026-12-25', name: '기독탄신일(성탄절)', year: 2026, isSubstitute: 0 },

  // 2027 (20 rows)
  { date: '2027-01-01', name: '신정', year: 2027, isSubstitute: 0 },
  { date: '2027-02-06', name: '설날 연휴', year: 2027, isSubstitute: 0 },
  { date: '2027-02-07', name: '설날', year: 2027, isSubstitute: 0 },
  { date: '2027-02-08', name: '설날 연휴', year: 2027, isSubstitute: 0 },
  { date: '2027-02-09', name: '대체공휴일(설날)', year: 2027, isSubstitute: 1 },
  { date: '2027-03-01', name: '삼일절', year: 2027, isSubstitute: 0 },
  { date: '2027-05-05', name: '어린이날', year: 2027, isSubstitute: 0 },
  { date: '2027-05-13', name: '부처님오신날', year: 2027, isSubstitute: 0 },
  { date: '2027-06-06', name: '현충일', year: 2027, isSubstitute: 0 },
  { date: '2027-08-15', name: '광복절', year: 2027, isSubstitute: 0 },
  { date: '2027-08-16', name: '대체공휴일(광복절)', year: 2027, isSubstitute: 1 },
  { date: '2027-09-14', name: '추석 연휴', year: 2027, isSubstitute: 0 },
  { date: '2027-09-15', name: '추석', year: 2027, isSubstitute: 0 },
  { date: '2027-09-16', name: '추석 연휴', year: 2027, isSubstitute: 0 },
  { date: '2027-10-03', name: '개천절', year: 2027, isSubstitute: 0 },
  { date: '2027-10-04', name: '대체공휴일(개천절)', year: 2027, isSubstitute: 1 },
  { date: '2027-10-09', name: '한글날', year: 2027, isSubstitute: 0 },
  { date: '2027-10-11', name: '대체공휴일(한글날)', year: 2027, isSubstitute: 1 },
  { date: '2027-12-25', name: '기독탄신일(성탄절)', year: 2027, isSubstitute: 0 },
  { date: '2027-12-27', name: '대체공휴일(성탄절)', year: 2027, isSubstitute: 1 },
];

const TIER_BASE_RATES: Record<SeatTier, Record<DayType, Record<TimeSlot, number>>> = {
  LARGE: {
    WEEKDAY: {
      MORNING: 500_000,
      AFTERNOON: 800_000,
      EVENING: 1_200_000,
      FULL_DAY: 2_200_000,
      LATE_NIGHT_SETUP: 450_000,
    },
    WEEKEND: {
      MORNING: 650_000,
      AFTERNOON: 1_050_000,
      EVENING: 1_550_000,
      FULL_DAY: 2_900_000,
      LATE_NIGHT_SETUP: 600_000,
    },
  },
  MEDIUM: {
    WEEKDAY: {
      MORNING: 250_000,
      AFTERNOON: 400_000,
      EVENING: 600_000,
      FULL_DAY: 1_100_000,
      LATE_NIGHT_SETUP: 250_000,
    },
    WEEKEND: {
      MORNING: 320_000,
      AFTERNOON: 520_000,
      EVENING: 780_000,
      FULL_DAY: 1_450_000,
      LATE_NIGHT_SETUP: 320_000,
    },
  },
  SMALL: {
    WEEKDAY: {
      MORNING: 120_000,
      AFTERNOON: 180_000,
      EVENING: 280_000,
      FULL_DAY: 520_000,
      LATE_NIGHT_SETUP: 120_000,
    },
    WEEKEND: {
      MORNING: 150_000,
      AFTERNOON: 240_000,
      EVENING: 360_000,
      FULL_DAY: 680_000,
      LATE_NIGHT_SETUP: 150_000,
    },
  },
};

function roundTo10k(val: number): number {
  return Math.round(val / 10_000) * 10_000;
}

function buildVenueBaseRates(venue: VenueSeed): VenueBaseRateDTO[] {
  const mult = venue.priceMultiplier ?? 1.0;
  const rates: VenueBaseRateDTO[] = [];
  const dayTypes: DayType[] = ['WEEKDAY', 'WEEKEND'];
  const slots: TimeSlot[] = ['MORNING', 'AFTERNOON', 'EVENING', 'FULL_DAY', 'LATE_NIGHT_SETUP'];

  for (const dayType of dayTypes) {
    for (const timeSlot of slots) {
      rates.push({
        dayType,
        timeSlot,
        priceKrw: roundTo10k(TIER_BASE_RATES[venue.seatTier][dayType][timeSlot] * mult),
      });
    }
  }
  return rates;
}

interface AncillaryTemplate {
  category: AncillaryFeeCategory;
  itemName: string;
  unitType: AncillaryUnitType;
  priceByTier: Record<SeatTier, number>;
}

const ANCILLARY_TEMPLATES: readonly AncillaryTemplate[] = [
  {
    category: 'HVAC',
    itemName: '냉난방 설비 사용료',
    unitType: 'PER_HOUR',
    priceByTier: { LARGE: 150_000, MEDIUM: 90_000, SMALL: 45_000 },
  },
  {
    category: 'PIANO_TUNING',
    itemName: '그랜드 피아노 사용 및 조율비',
    unitType: 'PER_SESSION',
    priceByTier: { LARGE: 250_000, MEDIUM: 200_000, SMALL: 150_000 },
  },
  {
    category: 'SPECIAL_LIGHTING',
    itemName: '특수조명(무빙라이트/팔로우스팟)',
    unitType: 'PER_SESSION',
    priceByTier: { LARGE: 300_000, MEDIUM: 180_000, SMALL: 100_000 },
  },
  {
    category: 'EXTRA_STAFF',
    itemName: '추가 무대·음향·조명 감독 인력비',
    unitType: 'PER_HOUR',
    priceByTier: { LARGE: 80_000, MEDIUM: 80_000, SMALL: 80_000 },
  },
  {
    category: 'EQUIPMENT',
    itemName: '고광량 빔프로젝터 및 영상 송출',
    unitType: 'PER_DAY',
    priceByTier: { LARGE: 350_000, MEDIUM: 200_000, SMALL: 100_000 },
  },
];

function buildTierFacilities(venue: VenueSeed) {
  if (venue.seatTier === 'LARGE') {
    return {
      loadingDockHeightM: 4.2,
      loadingDockWidthM: 3.6,
      hasFreightElevator: 1,
      parkingCapacity: 250 + ((venue.id * 37) % 351),
      dressingRoomCount: 8 + (venue.id % 5),
      dressingRoomCapacity: 60 + (venue.id % 5) * 10,
      hasRehearsalRoom: 1,
      rehearsalRoomDetail: '대연습실 1실(180㎡) 및 오케스트라 리허설룸 1실',
      hasLobby: 1,
      soundJson: JSON.stringify([
        { category: 'SOUND', name: 'Yamaha Rivage PM7 / DiGiCo Quantum', spec: '디지털 믹싱 콘솔 128ch', quantity: 1 },
        { category: 'SOUND', name: 'L-Acoustics K2 라인어레이', spec: '메인 PA 좌/우 12통 + 서브우퍼 6통', quantity: 1 },
      ]),
      lightingJson: JSON.stringify([
        { category: 'LIGHTING', name: 'MA Lighting grandMA3', spec: '조명 메인 콘솔 320회로 제어', quantity: 1 },
        { category: 'LIGHTING', name: 'Robe Forte LED 무빙스팟', spec: '고출력 LED 프로파일 무빙라이트', quantity: 24 },
      ]),
      videoJson: JSON.stringify([
        { category: 'VIDEO', name: 'Barco UDM-4K22 레이저 프로젝터', spec: '22,000 ANSI 루멘 4K 영상 송출', quantity: 1 },
      ]),
    };
  }
  if (venue.seatTier === 'MEDIUM') {
    return {
      loadingDockHeightM: 3.5,
      loadingDockWidthM: 3.0,
      hasFreightElevator: 1,
      parkingCapacity: 120 + ((venue.id * 19) % 81),
      dressingRoomCount: 4 + (venue.id % 3),
      dressingRoomCapacity: 30 + (venue.id % 4) * 5,
      hasRehearsalRoom: 1,
      rehearsalRoomDetail: '중연습실 1실(95㎡)',
      hasLobby: 1,
      soundJson: JSON.stringify([
        { category: 'SOUND', name: 'Yamaha CL5', spec: '디지털 믹싱 콘솔 72ch', quantity: 1 },
        { category: 'SOUND', name: 'd&b audiotechnik Y-Series', spec: '라인어레이 메인 스피커', quantity: 1 },
      ]),
      lightingJson: JSON.stringify([
        { category: 'LIGHTING', name: 'ETC Ion Xe 20', spec: '조명 콘솔 160회로', quantity: 1 },
      ]),
      videoJson: JSON.stringify([
        { category: 'VIDEO', name: 'Panasonic PT-RQ13K', spec: '10,000 ANSI 레이저 프로젝터', quantity: 1 },
      ]),
    };
  }
  return {
    loadingDockHeightM: venue.omitOptionalLoading ? null : 2.8,
    loadingDockWidthM: venue.omitOptionalLoading ? null : 2.4,
    hasFreightElevator: venue.omitOptionalLoading ? null : 0,
    parkingCapacity: venue.omitOptionalLoading ? null : 35,
    dressingRoomCount: 2 + (venue.id % 2),
    dressingRoomCapacity: 12 + (venue.id % 3) * 4,
    hasRehearsalRoom: 0,
    rehearsalRoomDetail: null,
    hasLobby: 1,
    soundJson: venue.omitOptionalLoading
      ? null
      : JSON.stringify([
          { category: 'SOUND', name: 'Allen & Heath SQ-6', spec: '디지털 콘솔 48ch', quantity: 1 },
        ]),
    lightingJson: venue.omitOptionalLoading
      ? null
      : JSON.stringify([
          { category: 'LIGHTING', name: 'ETC ColorSource 40', spec: 'LED/디머 60회로', quantity: 1 },
        ]),
    videoJson: null,
  };
}

export function seedDatabase(db: DbInstance, options: SeedOptions = {}): SeedSummary {
  const config = loadConfig();
  const encryptionKey = options.encryptionKey ?? config.ENCRYPTION_KEY;
  const referenceDate = options.referenceDate ?? getTodayKst();
  const holidaySet = new Set(KR_HOLIDAYS.map((h) => h.date));

  runInImmediateTransaction(db, () => {
    // 1. Macro-regions (5)
    const insertRegion = db.prepare(
      `INSERT OR IGNORE INTO region_zones (id, code, name_ko, display_order, center_lat, center_lng, svg_meta_json, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
    );
    for (const r of REGION_ZONES) {
      insertRegion.run(r.id, r.code, r.nameKo, r.displayOrder, r.centerLat, r.centerLng, '{}');
    }

    // 2. Sub-regions (27 covering all 17 시/도)
    const insertSubRegion = db.prepare(
      `INSERT OR IGNORE INTO sub_regions (id, zone_id, sido_name, sigungu_name, admin_code, lat, lng, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
    );
    for (const sr of SUB_REGIONS) {
      insertSubRegion.run(sr.id, sr.zoneId, sr.sidoName, sr.sigunguName, sr.adminCode, sr.lat, sr.lng);
    }

    // 3. Demo Users (6) — check existence first to skip redundant scrypt hashing on re-runs
    const findUserByEmail = db.prepare<[string], { id: number }>('SELECT id FROM users WHERE email = ?');
    const insertUser = db.prepare(
      `INSERT OR IGNORE INTO users (
        id, email, password_hash, name, role, organization,
        phone_enc, business_reg_no_enc, partner_approval_status, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    );
    for (const u of DEMO_USERS) {
      if (findUserByEmail.get(u.email)) {
        continue;
      }
      const passwordHash = hashPasswordSync('Demo1234!');
      const phoneEnc = encryptField(u.phone, encryptionKey);
      const bizEnc = encryptNullable(u.businessRegNo, encryptionKey);
      insertUser.run(
        u.id,
        u.email,
        passwordHash,
        u.name,
        u.role,
        u.organization,
        phoneEnc,
        bizEnc,
        u.partnerApprovalStatus,
      );
    }

    // 4. Korean Public Holidays 2025-2027 (58 rows)
    const insertHoliday = db.prepare(
      `INSERT OR IGNORE INTO kr_holidays (holiday_date, name, year, is_substitute)
       VALUES (?, ?, ?, ?)`,
    );
    for (const h of KR_HOLIDAYS) {
      insertHoliday.run(h.date, h.name, h.year, h.isSubstitute);
    }

    // 5. 20 Realistic Korean Venues + 200 Base Rates + 100 Ancillary Fees
    const insertVenue = db.prepare(
      `INSERT OR IGNORE INTO venues (
        id, partner_id, region_zone_id, sub_region_id,
        name_ko, name_en, road_address, detail_address, latitude, longitude,
        venue_type, genres_json, description,
        total_seats, seat_tier, seat_floor_breakdown_json, has_accessible_seats, wheelchair_seats,
        stage_type, stage_width_m, stage_depth_m, stage_height_m, batten_count,
        loading_dock_height_m, loading_dock_width_m, has_freight_elevator, parking_capacity,
        dressing_room_count, dressing_room_capacity, has_rehearsal_room, rehearsal_room_detail, has_lobby,
        sound_equipment_json, lighting_equipment_json, video_equipment_json,
        equipment_spec_pdf_path, equipment_spec_pdf_name,
        allow_late_night_work, noise_restriction, allow_fire_pyro, allow_confetti, allow_food_beverage,
        rental_policy_text, payment_deadline_business_days, deposit_rate_pct, approval_status
      ) VALUES (
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, 1, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?,
        NULL, NULL,
        ?, ?, 0, ?, 0,
        ?, 3, 30, 'APPROVED'
      )`,
    );
    const insertBaseRate = db.prepare(
      `INSERT OR IGNORE INTO venue_base_rates (venue_id, day_type, time_slot, price_krw)
       VALUES (?, ?, ?, ?)`,
    );
    const insertAncillaryFee = db.prepare(
      `INSERT OR IGNORE INTO venue_ancillary_fees (
        venue_id, category, item_name, unit_type, unit_price_krw, is_required, is_active
      ) VALUES (?, ?, ?, ?, ?, 0, 1)`,
    );

    const venueRatesMap = new Map<number, VenueBaseRateDTO[]>();
    const venueAncillaryMap = new Map<
      number,
      Array<{ id: number; category: AncillaryFeeCategory; itemName: string; unitType: AncillaryUnitType; unitPriceKrw: number }>
    >();

    for (const v of VENUES) {
      const fac = buildTierFacilities(v);
      const noiseRestriction = v.allowLateNightWork
        ? '22시 이후 야간 소음 65dB 이하 준수'
        : '주거지 인접으로 22시 이후 작업 및 반출 불가';
      const rentalPolicy =
        '대관 승인일로부터 3영업일 이내 전자계약 체결 및 보증금(30%) 결제를 완료해야 최종 확정됩니다.';

      insertVenue.run(
        v.id,
        v.partnerId,
        v.regionZoneId,
        v.subRegionId,
        v.nameKo,
        v.nameEn,
        v.roadAddress,
        v.detailAddress,
        v.lat,
        v.lng,
        v.venueType,
        JSON.stringify(v.genres),
        v.description,
        v.totalSeats,
        v.seatTier,
        JSON.stringify(v.seatFloorBreakdown),
        v.wheelchairSeats,
        v.stageType,
        v.stageWidthM,
        v.stageDepthM,
        v.stageHeightM,
        v.battenCount,
        fac.loadingDockHeightM,
        fac.loadingDockWidthM,
        fac.hasFreightElevator,
        fac.parkingCapacity,
        fac.dressingRoomCount,
        fac.dressingRoomCapacity,
        fac.hasRehearsalRoom,
        fac.rehearsalRoomDetail,
        fac.hasLobby,
        fac.soundJson,
        fac.lightingJson,
        fac.videoJson,
        v.allowLateNightWork ? 1 : 0,
        noiseRestriction,
        v.allowConfetti ? 1 : 0,
        rentalPolicy,
      );

      const rates = buildVenueBaseRates(v);
      venueRatesMap.set(v.id, rates);
      for (const rate of rates) {
        insertBaseRate.run(v.id, rate.dayType, rate.timeSlot, rate.priceKrw);
      }

      for (const tpl of ANCILLARY_TEMPLATES) {
        insertAncillaryFee.run(
          v.id,
          tpl.category,
          tpl.itemName,
          tpl.unitType,
          tpl.priceByTier[v.seatTier],
        );
      }

      const feeRows = db
        .prepare<
          [number],
          { id: number; category: AncillaryFeeCategory; item_name: string; unit_type: AncillaryUnitType; unit_price_krw: number }
        >(
          `SELECT id, category, item_name, unit_type, unit_price_krw
           FROM venue_ancillary_fees WHERE venue_id = ? ORDER BY id ASC`,
        )
        .all(v.id);
      venueAncillaryMap.set(
        v.id,
        feeRows.map((r) => ({
          id: r.id,
          category: r.category,
          itemName: r.item_name,
          unitType: r.unit_type,
          unitPriceKrw: r.unit_price_krw,
        })),
      );
    }

    // 6. Partner Manual Blocks in venue_schedule_slots (HOUSE_EVENT & MAINTENANCE)
    const insertScheduleSlot = db.prepare(
      `INSERT OR IGNORE INTO venue_schedule_slots (
        venue_id, slot_date, time_slot, status, block_source, block_title, confirmed_booking_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );

    const manualBlocks: Array<{
      venueId: number;
      date: string;
      slots: Array<'MORNING' | 'AFTERNOON' | 'EVENING'>;
      source: 'HOUSE_EVENT' | 'MAINTENANCE';
      title: string;
    }> = [
      {
        venueId: 5,
        date: addCalendarDays(referenceDate, 5),
        slots: ['AFTERNOON', 'EVENING'],
        source: 'HOUSE_EVENT',
        title: '청주시립교향악단 정기연주회',
      },
      {
        venueId: 5,
        date: addCalendarDays(referenceDate, 12),
        slots: ['MORNING', 'AFTERNOON', 'EVENING'],
        source: 'HOUSE_EVENT',
        title: '충북 문화예술 페스티벌',
      },
      {
        venueId: 1,
        date: addCalendarDays(referenceDate, 4),
        slots: ['EVENING'],
        source: 'HOUSE_EVENT',
        title: '서울시뮤지컬단 겨울 정기공연',
      },
      {
        venueId: 1,
        date: addCalendarDays(referenceDate, 9),
        slots: ['MORNING', 'AFTERNOON', 'EVENING'],
        source: 'MAINTENANCE',
        title: '무대 상부 배튼 정기 안전점검',
      },
      {
        venueId: 9,
        date: addCalendarDays(referenceDate, 6),
        slots: ['EVENING'],
        source: 'HOUSE_EVENT',
        title: '광주시립국악관현악단 기획공연',
      },
      {
        venueId: 13,
        date: addCalendarDays(referenceDate, 7),
        slots: ['AFTERNOON', 'EVENING'],
        source: 'HOUSE_EVENT',
        title: '부산시립교향악단 특별연주회',
      },
      {
        venueId: 17,
        date: addCalendarDays(referenceDate, 10),
        slots: ['MORNING', 'AFTERNOON', 'EVENING'],
        source: 'HOUSE_EVENT',
        title: '강릉 겨울 클래식 페스티벌',
      },
    ];

    for (const block of manualBlocks) {
      for (const slot of block.slots) {
        insertScheduleSlot.run(block.venueId, block.date, slot, 'OCCUPIED', block.source, block.title, null);
      }
    }

    // 7. 7 Seeded Bookings + Slot Requests + Confirmed Locks + Segments + Ancillary + History + Contracts + Payments
    const insertBooking = db.prepare(
      `INSERT OR IGNORE INTO booking_applications (
        id, application_no, venue_id, planner_id, tour_plan_id,
        performance_title, performance_genre, host_org, organizer_org, organizer_contact_enc,
        expected_audience_count, notes, status,
        base_fee_krw, ancillary_fee_krw, subtotal_krw, vat_krw, total_fee_krw, deposit_fee_krw,
        submitted_at, approved_at, payment_due_at, confirmed_at
      ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertSlotRequest = db.prepare(
      `INSERT OR IGNORE INTO booking_slot_requests (
        booking_id, venue_id, slot_date, time_slot, requested_slot_type, queue_number
      ) VALUES (?, ?, ?, ?, ?, ?)`,
    );
    const insertLock = db.prepare(
      `INSERT OR IGNORE INTO confirmed_slot_locks (venue_id, slot_date, time_slot, booking_id)
       VALUES (?, ?, ?, ?)`,
    );
    const insertSegment = db.prepare(
      `INSERT OR IGNORE INTO booking_schedule_segments (booking_id, phase, start_datetime, end_datetime, notes)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const insertBookingAncillary = db.prepare(
      `INSERT OR IGNORE INTO booking_ancillary_items (
        booking_id, ancillary_fee_id, item_name, unit_type, unit_price_krw, quantity, line_total_krw
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertHistory = db.prepare(
      `INSERT OR IGNORE INTO booking_status_history (
        id, booking_id, from_status, to_status, actor_id, actor_role, action, reason, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const insertContract = db.prepare(
      `INSERT OR IGNORE INTO contracts (
        id, booking_id, provider, external_document_id, status, signer_name,
        signature_data_enc, contract_hash_sha256, signed_pdf_path, signed_at, expires_at
      ) VALUES (?, ?, 'MODUSIGN_SANDBOX', ?, 'SIGNED', ?, ?, ?, NULL, ?, ?)`,
    );
    const insertPayment = db.prepare(
      `INSERT OR IGNORE INTO payments (
        id, booking_id, payment_type, method, pg_provider, pg_transaction_id, idempotency_key,
        amount_krw, base_fee_krw, ancillary_fee_krw, vat_krw, status, settlement_status,
        virtual_account_info_enc, receipt_no, paid_at, settled_at
      ) VALUES (?, ?, ?, ?, 'PG_SANDBOX', ?, ?, ?, ?, ?, ?, 'PAID', ?, ?, ?, ?, ?)`,
    );

    const findBookingById = db.prepare<[number], { id: number }>(
      'SELECT id FROM booking_applications WHERE id = ?',
    );

    interface SeedBookingSpec {
      id: number;
      applicationNo: string;
      venueId: number;
      plannerId: number;
      plannerName: string;
      partnerId: number;
      title: string;
      genre: string;
      hostOrg: string;
      organizerOrg: string;
      contact: string;
      audience: number;
      status: 'CONFIRMED' | 'APPROVED' | 'UNDER_REVIEW' | 'SUBMITTED';
      slots: Array<{ date: string; timeSlot: TimeSlot; queueNumber: number }>;
      ancillaryPicks: Array<{ category: AncillaryFeeCategory; quantity: number }>;
      submittedAt: string;
      approvedAt: string | null;
      paymentDueAt: string | null;
      confirmedAt: string | null;
      payment?: {
        id: number;
        paymentType: 'FULL' | 'DEPOSIT';
        method: 'CARD' | 'BANK_TRANSFER' | 'VIRTUAL_ACCOUNT';
        settlementStatus: 'SETTLED' | 'PENDING';
        virtualAccountInfo?: { bankName: string; accountNumber: string; dueAt: string };
      };
    }

    const refMinus10 = addCalendarDays(referenceDate, -10);
    const refMinus5 = addCalendarDays(referenceDate, -5);
    const refPlus14 = addCalendarDays(referenceDate, 14);
    const refPlus18 = addCalendarDays(referenceDate, 18);
    const refPlus20 = addCalendarDays(referenceDate, 20);
    const refPlus22 = addCalendarDays(referenceDate, 22);
    const booking7Due = addKoreanBusinessDays(referenceDate, 3, holidaySet);

    const bookingSpecs: SeedBookingSpec[] = [
      {
        id: 1,
        applicationNo: 'APP-SEED-0001',
        venueId: 5,
        plannerId: 1,
        plannerName: '김기획',
        partnerId: 3,
        title: '청주 겨울 필하모닉 갈라 콘서트',
        genre: '클래식',
        hostOrg: '서울문화기획',
        organizerOrg: '서울문화기획',
        contact: '010-2100-1001',
        audience: 1200,
        status: 'CONFIRMED',
        slots: [{ date: refMinus10, timeSlot: 'FULL_DAY', queueNumber: 1 }],
        ancillaryPicks: [
          { category: 'HVAC', quantity: 4 },
          { category: 'SPECIAL_LIGHTING', quantity: 1 },
        ],
        submittedAt: `${addCalendarDays(referenceDate, -25)}T01:00:00.000Z`,
        approvedAt: `${addCalendarDays(referenceDate, -20)}T03:00:00.000Z`,
        paymentDueAt: addKoreanBusinessDays(addCalendarDays(referenceDate, -20), 3, holidaySet).utcIso,
        confirmedAt: `${addCalendarDays(referenceDate, -18)}T05:00:00.000Z`,
        payment: { id: 1, paymentType: 'FULL', method: 'CARD', settlementStatus: 'SETTLED' },
      },
      {
        id: 2,
        applicationNo: 'APP-SEED-0002',
        venueId: 1,
        plannerId: 1,
        plannerName: '김기획',
        partnerId: 3,
        title: '2026 서울 송년 뮤지컬 갈라쇼',
        genre: '뮤지컬',
        hostOrg: '서울문화기획',
        organizerOrg: '서울문화기획',
        contact: '010-2100-1001',
        audience: 2400,
        status: 'CONFIRMED',
        slots: [{ date: refPlus14, timeSlot: 'EVENING', queueNumber: 1 }],
        ancillaryPicks: [{ category: 'SPECIAL_LIGHTING', quantity: 1 }],
        submittedAt: `${addCalendarDays(referenceDate, -12)}T02:00:00.000Z`,
        approvedAt: `${addCalendarDays(referenceDate, -8)}T04:00:00.000Z`,
        paymentDueAt: addKoreanBusinessDays(addCalendarDays(referenceDate, -8), 3, holidaySet).utcIso,
        confirmedAt: `${addCalendarDays(referenceDate, -6)}T06:00:00.000Z`,
        payment: { id: 2, paymentType: 'DEPOSIT', method: 'BANK_TRANSFER', settlementStatus: 'SETTLED' },
      },
      {
        id: 3,
        applicationNo: 'APP-SEED-0003',
        venueId: 13,
        plannerId: 1,
        plannerName: '김기획',
        partnerId: 4,
        title: '부산 클래식 피아노 리사이틀',
        genre: '클래식',
        hostOrg: '서울문화기획',
        organizerOrg: '서울문화기획',
        contact: '010-2100-1001',
        audience: 1100,
        status: 'CONFIRMED',
        slots: [
          { date: refMinus5, timeSlot: 'AFTERNOON', queueNumber: 1 },
          { date: refMinus5, timeSlot: 'EVENING', queueNumber: 1 },
        ],
        ancillaryPicks: [{ category: 'PIANO_TUNING', quantity: 1 }],
        submittedAt: `${addCalendarDays(referenceDate, -20)}T01:30:00.000Z`,
        approvedAt: `${addCalendarDays(referenceDate, -16)}T03:30:00.000Z`,
        paymentDueAt: addKoreanBusinessDays(addCalendarDays(referenceDate, -16), 3, holidaySet).utcIso,
        confirmedAt: `${addCalendarDays(referenceDate, -14)}T05:30:00.000Z`,
        payment: { id: 3, paymentType: 'FULL', method: 'CARD', settlementStatus: 'SETTLED' },
      },
      {
        id: 4,
        applicationNo: 'APP-SEED-0004',
        venueId: 9,
        plannerId: 2,
        plannerName: '이투어',
        partnerId: 4,
        title: '호남권 전국투어 오케스트라 초청공연',
        genre: '클래식',
        hostOrg: '전국투어프로덕션',
        organizerOrg: '전국투어프로덕션',
        contact: '010-2100-1002',
        audience: 1300,
        status: 'CONFIRMED',
        slots: [{ date: refPlus18, timeSlot: 'FULL_DAY', queueNumber: 1 }],
        ancillaryPicks: [],
        submittedAt: `${addCalendarDays(referenceDate, -10)}T02:00:00.000Z`,
        approvedAt: `${addCalendarDays(referenceDate, -6)}T03:00:00.000Z`,
        paymentDueAt: addKoreanBusinessDays(addCalendarDays(referenceDate, -6), 3, holidaySet).utcIso,
        confirmedAt: `${addCalendarDays(referenceDate, -4)}T06:00:00.000Z`,
        payment: {
          id: 4,
          paymentType: 'DEPOSIT',
          method: 'VIRTUAL_ACCOUNT',
          settlementStatus: 'PENDING',
          virtualAccountInfo: {
            bankName: '국민은행',
            accountNumber: '041-2026-0004-99',
            dueAt: addKoreanBusinessDays(addCalendarDays(referenceDate, -6), 3, holidaySet).utcIso,
          },
        },
      },
      {
        id: 5,
        applicationNo: 'APP-SEED-0005',
        venueId: 5,
        plannerId: 1,
        plannerName: '김기획',
        partnerId: 3,
        title: '청주 신년 발레 갈라 (선순위 신청)',
        genre: '무용',
        hostOrg: '서울문화기획',
        organizerOrg: '서울문화기획',
        contact: '010-2100-1001',
        audience: 1250,
        status: 'UNDER_REVIEW',
        slots: [{ date: refPlus20, timeSlot: 'EVENING', queueNumber: 1 }],
        ancillaryPicks: [{ category: 'HVAC', quantity: 2 }],
        submittedAt: `${addCalendarDays(referenceDate, -2)}T01:00:00.000Z`,
        approvedAt: null,
        paymentDueAt: null,
        confirmedAt: null,
      },
      {
        id: 6,
        applicationNo: 'APP-SEED-0006',
        venueId: 5,
        plannerId: 2,
        plannerName: '이투어',
        partnerId: 3,
        title: '전국투어 뮤지컬 청주공연 (후순위 대기)',
        genre: '뮤지컬',
        hostOrg: '전국투어프로덕션',
        organizerOrg: '전국투어프로덕션',
        contact: '010-2100-1002',
        audience: 1400,
        status: 'SUBMITTED',
        slots: [{ date: refPlus20, timeSlot: 'EVENING', queueNumber: 2 }],
        ancillaryPicks: [{ category: 'SPECIAL_LIGHTING', quantity: 1 }],
        submittedAt: `${addCalendarDays(referenceDate, -1)}T04:00:00.000Z`,
        approvedAt: null,
        paymentDueAt: null,
        confirmedAt: null,
      },
      {
        id: 7,
        applicationNo: 'APP-SEED-0007',
        venueId: 3,
        plannerId: 1,
        plannerName: '김기획',
        partnerId: 3,
        title: '마포 겨울 실내악 페스티벌',
        genre: '클래식',
        hostOrg: '서울문화기획',
        organizerOrg: '서울문화기획',
        contact: '010-2100-1001',
        audience: 620,
        status: 'APPROVED',
        slots: [{ date: refPlus22, timeSlot: 'AFTERNOON', queueNumber: 1 }],
        ancillaryPicks: [{ category: 'PIANO_TUNING', quantity: 1 }],
        submittedAt: `${addCalendarDays(referenceDate, -3)}T01:00:00.000Z`,
        approvedAt: `${referenceDate}T02:00:00.000Z`,
        paymentDueAt: booking7Due.utcIso,
        confirmedAt: null,
      },
    ];

    let historyIdCounter = 1;

    for (const spec of bookingSpecs) {
      const venueRates = venueRatesMap.get(spec.venueId)!;
      const venueFees = venueAncillaryMap.get(spec.venueId)!;
      const pickedFees = spec.ancillaryPicks.map((pick) => {
        const fee = venueFees.find((f) => f.category === pick.category)!;
        return {
          fee,
          quantity: pick.quantity,
        };
      });

      const pricing = calculateBookingPrice({
        baseRates: venueRates,
        slots: spec.slots.map((s) => ({ slotDate: s.date, timeSlot: s.timeSlot })),
        ancillaryItems: pickedFees.map((p) => ({
          itemName: p.fee.itemName,
          unitPriceKrw: p.fee.unitPriceKrw,
          quantity: p.quantity,
        })),
        holidays: holidaySet,
      });

      if (!findBookingById.get(spec.id)) {
        insertBooking.run(
          spec.id,
          spec.applicationNo,
          spec.venueId,
          spec.plannerId,
          spec.title,
          spec.genre,
          spec.hostOrg,
          spec.organizerOrg,
          encryptField(spec.contact, encryptionKey),
          spec.audience,
          '시드 테스트 대관 신청 데이터',
          spec.status,
          pricing.baseFeeKrw,
          pricing.ancillaryFeeKrw,
          pricing.subtotalKrw,
          pricing.vatKrw,
          pricing.totalFeeKrw,
          pricing.depositFeeKrw,
          spec.submittedAt,
          spec.approvedAt,
          spec.paymentDueAt,
          spec.confirmedAt,
        );
      }

      // Slot requests, confirmed locks, and schedule slot statuses
      for (const s of spec.slots) {
        const atomicSlots = expandTimeSlot(s.timeSlot);
        for (const atomic of atomicSlots) {
          insertSlotRequest.run(spec.id, spec.venueId, s.date, atomic, s.timeSlot, s.queueNumber);
          if (spec.status === 'CONFIRMED') {
            insertLock.run(spec.venueId, s.date, atomic, spec.id);
            insertScheduleSlot.run(
              spec.venueId,
              s.date,
              atomic,
              'OCCUPIED',
              'CONFIRMED_BOOKING',
              spec.title,
              spec.id,
            );
          } else {
            insertScheduleSlot.run(spec.venueId, s.date, atomic, 'PENDING', 'NONE', null, null);
          }
        }
      }

      // 4-phase schedule segments anchored on first slot date
      const anchorDate = spec.slots[0].date;
      insertSegment.run(spec.id, 'SETUP', `${anchorDate}T09:00:00+09:00`, `${anchorDate}T12:00:00+09:00`, '무대 장치 반입 및 셋업');
      insertSegment.run(spec.id, 'REHEARSAL', `${anchorDate}T13:00:00+09:00`, `${anchorDate}T16:30:00+09:00`, '음향·조명 테크니컬 리허설');
      insertSegment.run(spec.id, 'PERFORMANCE', `${anchorDate}T18:30:00+09:00`, `${anchorDate}T20:30:00+09:00`, '본공연 진행');
      insertSegment.run(spec.id, 'STRIKE', `${anchorDate}T20:30:00+09:00`, `${anchorDate}T22:00:00+09:00`, '무대 철수 및 원상 복구');

      // Ancillary snapshot items
      for (const p of pickedFees) {
        insertBookingAncillary.run(
          spec.id,
          p.fee.id,
          p.fee.itemName,
          p.fee.unitType,
          p.fee.unitPriceKrw,
          p.quantity,
          Math.round(p.fee.unitPriceKrw * p.quantity),
        );
      }

      // Status history audit trail
      insertHistory.run(
        historyIdCounter++,
        spec.id,
        null,
        'SUBMITTED',
        spec.plannerId,
        'PLANNER',
        'SUBMIT',
        '대관 신청 접수',
        spec.submittedAt,
      );
      if (spec.status !== 'SUBMITTED') {
        insertHistory.run(
          historyIdCounter++,
          spec.id,
          'SUBMITTED',
          'UNDER_REVIEW',
          spec.partnerId,
          'PARTNER',
          'START_REVIEW',
          '서류 심사 개시',
          spec.approvedAt ?? spec.submittedAt,
        );
      }
      if (spec.status === 'APPROVED' || spec.status === 'CONFIRMED') {
        insertHistory.run(
          historyIdCounter++,
          spec.id,
          'UNDER_REVIEW',
          'APPROVED',
          spec.partnerId,
          'PARTNER',
          'APPROVE',
          '대관 심사 승인 완료',
          spec.approvedAt!,
        );
      }
      if (spec.status === 'CONFIRMED' && spec.payment) {
        insertHistory.run(
          historyIdCounter++,
          spec.id,
          'APPROVED',
          'CONTRACT_SIGNED',
          spec.plannerId,
          'PLANNER',
          'SIGN_CONTRACT',
          '전자계약서 서명 완료',
          spec.confirmedAt!,
        );
        insertHistory.run(
          historyIdCounter++,
          spec.id,
          'CONTRACT_SIGNED',
          'CONFIRMED',
          spec.plannerId,
          'PLANNER',
          'CONFIRM_PAYMENT',
          '결제 완료 및 대관 최종 확정',
          spec.confirmedAt!,
        );

        const contractHash = crypto
          .createHash('sha256')
          .update(`SEED-CONTRACT:${spec.applicationNo}:${spec.plannerName}:${pricing.totalFeeKrw}`)
          .digest('hex');

        insertContract.run(
          spec.id,
          spec.id,
          `MODUSIGN-SEED-${String(spec.id).padStart(4, '0')}`,
          spec.plannerName,
          encryptField(`data:signature/seed;signer=${spec.plannerName};app=${spec.applicationNo}`, encryptionKey),
          contractHash,
          spec.confirmedAt!,
          spec.paymentDueAt!,
        );

        const paidAmount =
          spec.payment.paymentType === 'FULL' ? pricing.totalFeeKrw : pricing.depositFeeKrw;
        const vaEnc = spec.payment.virtualAccountInfo
          ? encryptField(JSON.stringify(spec.payment.virtualAccountInfo), encryptionKey)
          : null;

        insertPayment.run(
          spec.payment.id,
          spec.id,
          spec.payment.paymentType,
          spec.payment.method,
          `PG-SEED-TX-${String(spec.payment.id).padStart(4, '0')}`,
          `idem-seed-booking-${spec.id}`,
          paidAmount,
          pricing.baseFeeKrw,
          pricing.ancillaryFeeKrw,
          pricing.vatKrw,
          spec.payment.settlementStatus,
          vaEnc,
          `RCPT-SEED-${String(spec.payment.id).padStart(4, '0')}`,
          spec.confirmedAt!,
          spec.payment.settlementStatus === 'SETTLED' ? spec.confirmedAt! : null,
        );
      }
    }

    // 8. 30 Days of venue_daily_views (600 rows = 20 venues × 30 days)
    const insertDailyView = db.prepare(
      `INSERT OR IGNORE INTO venue_daily_views (venue_id, view_date, view_count)
       VALUES (?, ?, ?)`,
    );
    for (const v of VENUES) {
      const base = v.seatTier === 'LARGE' ? 45 : v.seatTier === 'MEDIUM' ? 20 : 8;
      const range = v.seatTier === 'LARGE' ? 75 : v.seatTier === 'MEDIUM' ? 45 : 25;
      for (let dayOffset = -29; dayOffset <= 0; dayOffset += 1) {
        const viewDate = addCalendarDays(referenceDate, dayOffset);
        const viewCount = base + ((v.id * 17 + (dayOffset + 30) * 13) % range);
        insertDailyView.run(v.id, viewDate, viewCount);
      }
    }

    // 9. Sample Tour Plan (1) + Stops (3 across 3 macro-regions)
    db.prepare(
      `INSERT OR IGNORE INTO tour_plans (id, planner_id, title, description)
       VALUES (1, 1, '2026 전국 겨울 투어 기획', '수도권·충청권·영남권 3대 권역 대표 대극장 순회 공연 투어 일정')`,
    ).run();

    const insertTourStop = db.prepare(
      `INSERT OR IGNORE INTO tour_plan_stops (id, tour_plan_id, venue_id, slot_date, time_slot, stop_order, notes)
       VALUES (?, 1, ?, ?, ?, ?, ?)`,
    );
    insertTourStop.run(1, 1, addCalendarDays(referenceDate, 24), 'EVENING', 1, '수도권 개막 공연');
    insertTourStop.run(2, 5, addCalendarDays(referenceDate, 26), 'FULL_DAY', 2, '충청권 거점 공연 (셋업 포함 전일)');
    insertTourStop.run(3, 13, addCalendarDays(referenceDate, 28), 'EVENING', 3, '영남권 피날레 공연');

    // 10. Sample Notifications (6 rows)
    const insertNotification = db.prepare(
      `INSERT OR IGNORE INTO notifications (
        id, user_id, booking_id, event_type, channel, title, body, delivery_status, is_read
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'SENT', ?)`,
    );
    insertNotification.run(1, 1, 1, 'BOOKING_CONFIRMED', 'IN_APP', '대관 최종 확정 안내', '청주예술의전당 대공연장 대관이 최종 확정되었습니다.', 1);
    insertNotification.run(2, 1, 1, 'BOOKING_CONFIRMED', 'EMAIL', '대관 최종 확정 안내', '청주예술의전당 대공연장 대관 계약 및 결제가 완료되었습니다.', 1);
    insertNotification.run(3, 1, 7, 'BOOKING_APPROVED', 'IN_APP', '대관 심사 승인 완료', '마포아트센터 아트홀 맥 대관이 승인되었습니다. 3영업일 이내 전자서명 및 결제를 완료해주세요.', 0);
    insertNotification.run(4, 1, 7, 'BOOKING_APPROVED', 'ALIMTALK', '대관 심사 승인 완료', '[알림톡] 마포아트센터 아트홀 맥 대관 승인 완료 — 결제 기한 내 계약 진행 바랍니다.', 0);
    insertNotification.run(5, 3, 5, 'BOOKING_SUBMITTED', 'IN_APP', '신규 대관 신청 접수', '청주예술의전당 대공연장에 신규 대관 신청(접수순번 #1, #2)이 접수되었습니다.', 0);
    insertNotification.run(6, 2, 4, 'BOOKING_CONFIRMED', 'IN_APP', '대관 최종 확정 안내', '광주예술의전당 대극장 대관이 최종 확정되었습니다.', 0);

    // 11. Sample CS Inquiries (2 rows)
    const insertCs = db.prepare(
      `INSERT OR IGNORE INTO cs_inquiries (
        id, user_id, booking_id, category, subject, body, status, admin_reply, resolved_by, resolved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insertCs.run(
      1,
      1,
      5,
      'VENUE',
      '청주예술의전당 대형 무대차량 반입 시간 문의',
      '11톤 윙바디 차량 2대 동시 접안 가능한 시간대 확인 부탁드립니다.',
      'OPEN',
      null,
      null,
      null,
    );
    insertCs.run(
      2,
      3,
      null,
      'ACCOUNT',
      '장비 사양 PDF 업로드 용량 문의',
      '공연장 기술 라이더 PDF 파일의 최대 업로드 용량 제한을 확인하고 싶습니다.',
      'RESOLVED',
      '장비 사양 PDF 및 대관 첨부 서류는 파일당 최대 20MB까지 업로드 가능합니다.',
      6,
      `${addCalendarDays(referenceDate, -1)}T06:00:00.000Z`,
    );
  });

  const count = (table: string): number =>
    (db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt: number }).cnt;

  return {
    regionZones: count('region_zones'),
    subRegions: count('sub_regions'),
    users: count('users'),
    venues: count('venues'),
    baseRates: count('venue_base_rates'),
    ancillaryFees: count('venue_ancillary_fees'),
    krHolidays: count('kr_holidays'),
    scheduleSlots: count('venue_schedule_slots'),
    bookings: count('booking_applications'),
    confirmedLocks: count('confirmed_slot_locks'),
    dailyViews: count('venue_daily_views'),
    tourPlans: count('tour_plans'),
    notifications: count('notifications'),
    csInquiries: count('cs_inquiries'),
  };
}

const isMainModule =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  const config = loadConfig();
  const db = createDatabase({ dbPath: config.DB_PATH });
  try {
    const summary = seedDatabase(db);
    console.log(`[db:seed] Seeded database at ${config.DB_PATH}:`, JSON.stringify(summary));
  } finally {
    closeDatabase(db);
  }
}
