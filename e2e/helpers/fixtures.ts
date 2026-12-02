import { Buffer } from 'node:buffer';
import {
  MANDATORY_DOC_TYPES,
  type MandatoryDocType,
  type RegionCode,
  type SchedulePhase,
  type TimeSlot,
} from './constants';
import { addDaysYmd, uniqueTag } from './slotAllocator';

/**
 * Genuine in-memory file fixture generators (PDF 1.4, PNG, OPC/OOXML DOCX)
 * and domain payload builders for Appendix 1 venues and 4-phase bookings.
 *
 * Zero external dependencies — Node.js built-ins only.
 */

export interface UploadFilePayload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

export interface ScheduleSegmentInput {
  phase: SchedulePhase;
  startDatetime: string;
  endDatetime: string;
  notes?: string;
}

export interface BookingAncillaryItemInput {
  feeId: string | number;
  quantity: number;
}

export interface BookingPayloadOptions {
  venueId: string | number;
  slotDate: string;
  timeSlot: TimeSlot;
  performanceTitle?: string;
  performanceGenre?: string;
  hostOrg?: string;
  organizerOrg?: string;
  organizerContact?: string;
  expectedAudienceCount?: number;
  ancillaryItems?: BookingAncillaryItemInput[];
  tourPlanId?: string | number;
  slots?: Array<{ slotDate: string; timeSlot: TimeSlot }>;
  scheduleSegments?: ScheduleSegmentInput[];
}

export interface BookingPayload {
  venueId: string | number;
  performanceTitle: string;
  performanceGenre: string;
  hostOrg: string;
  organizerOrg: string;
  organizerContact: string;
  expectedAudienceCount: number;
  slots: Array<{ slotDate: string; timeSlot: TimeSlot }>;
  scheduleSegments: ScheduleSegmentInput[];
  ancillaryItems?: BookingAncillaryItemInput[];
  tourPlanId?: string | number;
}

export interface BookingCreatorClientLike {
  createBooking(
    payload: BookingPayload | Record<string, unknown>,
    files?: Record<string, UploadFilePayload>,
  ): Promise<{
    status: number;
    ok: boolean;
    headers: Record<string, string>;
    body: Record<string, unknown>;
    rawText: string;
  }>;
}

export interface SubmitCompleteBookingOptions extends BookingPayloadOptions {
  docTag?: string;
  omitDocTypes?: MandatoryDocType[];
  docsOverride?: Partial<Record<MandatoryDocType, UploadFilePayload>>;
}

// Precompute IEEE 802.3 CRC-32 lookup table for pure-Node ZIP/DOCX creation.
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let bit = 0; bit < 8; bit += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function escapeXmlText(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildStoredZip(
  entries: Array<{ name: string; content: Buffer }>,
): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const data = entry.content;
    const checksum = crc32(data);

    // Local File Header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // PK\x03\x04
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(0, 8); // compression method: 0 (store)
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(data.length, 18); // compressed size
    localHeader.writeUInt32LE(data.length, 22); // uncompressed size
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localParts.push(localHeader, nameBuf, data);

    // Central Directory Header (46 bytes + name)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // PK\x01\x02
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(0, 10); // store
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // relative local header offset

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + data.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // PK\x05\x06
  eocd.writeUInt16LE(0, 4); // disk num
  eocd.writeUInt16LE(0, 6); // cd disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment len

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

/**
 * Generates a syntactically valid PDF 1.4 binary buffer with exact xref offsets.
 * Varying `label` yields distinct SHA-256 checksums for document versioning tests.
 */
export function createMinimalPdfBuffer(label = 'E2E Test Document'): Buffer {
  const safeLabel = label.replace(/[()\\]/g, '_').replace(/[^\x20-\x7e]/g, '_');
  const streamContent = `BT\n/F1 12 Tf\n72 720 Td\n(${safeLabel}) Tj\nET\n`;
  const streamBytes = Buffer.byteLength(streamContent, 'ascii');

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${streamBytes} >>\nstream\n${streamContent}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  const header = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const chunks: Buffer[] = [Buffer.from(header, 'latin1')];
  const offsets: number[] = [0];
  let bytePos = chunks[0].length;

  for (const obj of objects) {
    offsets.push(bytePos);
    const objBuf = Buffer.from(obj, 'ascii');
    chunks.push(objBuf);
    bytePos += objBuf.length;
  }

  const xrefStart = bytePos;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(Buffer.from(xref + trailer, 'ascii'));

  return Buffer.concat(chunks);
}

/**
 * Returns a deterministic valid 67-byte 1x1 transparent PNG image buffer.
 */
export function createMinimalPngBuffer(): Buffer {
  return Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
      '0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex',
  );
}

/**
 * Generates a valid OPC/OOXML .docx ZIP buffer (PK\x03\x04 + IEEE CRC-32)
 * containing [Content_Types].xml, _rels/.rels, and word/document.xml.
 */
export function createMinimalDocxBuffer(text = 'Cast & Staff Roster'): Buffer {
  const contentTypesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '</Types>';

  const relsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '</Relationships>';

  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body><w:p><w:r><w:t>${escapeXmlText(text)}</w:t></w:r></w:p></w:body>` +
    '</w:document>';

  return buildStoredZip([
    { name: '[Content_Types].xml', content: Buffer.from(contentTypesXml, 'utf8') },
    { name: '_rels/.rels', content: Buffer.from(relsXml, 'utf8') },
    { name: 'word/document.xml', content: Buffer.from(documentXml, 'utf8') },
  ]);
}

export function createFourMandatoryDocs(
  tag = 'v1',
): Record<MandatoryDocType, UploadFilePayload> {
  return {
    PERFORMANCE_PROPOSAL: {
      name: `proposal_${tag}.pdf`,
      mimeType: 'application/pdf',
      buffer: createMinimalPdfBuffer(`Performance Proposal ${tag}`),
    },
    CAST_STAFF_ROSTER: {
      name: `roster_${tag}.docx`,
      mimeType:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: createMinimalDocxBuffer(`Cast and Staff Roster ${tag}`),
    },
    SAFETY_PLAN: {
      name: `safety_${tag}.pdf`,
      mimeType: 'application/pdf',
      buffer: createMinimalPdfBuffer(`Safety Management Plan ${tag}`),
    },
    BUSINESS_REG_CERT: {
      name: `bizreg_${tag}.pdf`,
      mimeType: 'application/pdf',
      buffer: createMinimalPdfBuffer(`Business Registration Cert ${tag}`),
    },
  };
}

export function createSupplementDoc(
  round: number,
  kind: 'pdf' | 'png' = 'pdf',
): UploadFilePayload {
  if (kind === 'png') {
    return {
      name: `supplement_v${round}.png`,
      mimeType: 'image/png',
      buffer: createMinimalPngBuffer(),
    };
  }
  return {
    name: `supplement_v${round}.pdf`,
    mimeType: 'application/pdf',
    buffer: createMinimalPdfBuffer(
      `Supplement Document Round ${round} ts=${Date.now()}`,
    ),
  };
}

export function createInvalidFile(
  kind: 'disallowed_exe' | 'oversized_21mb' | 'empty' | 'disallowed_txt',
): UploadFilePayload {
  switch (kind) {
    case 'disallowed_exe':
      return {
        name: 'malicious_payload.exe',
        mimeType: 'application/x-msdownload',
        buffer: Buffer.from('MZ\x90\x00\x03\x00\x00\x00E2E_EXE_TEST', 'latin1'),
      };
    case 'oversized_21mb':
      return {
        name: 'oversized_21mb.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.concat([
          Buffer.from('%PDF-1.4\n', 'ascii'),
          Buffer.alloc(21 * 1024 * 1024, 0x20),
          Buffer.from('\n%%EOF\n', 'ascii'),
        ]),
      };
    case 'empty':
      return {
        name: 'empty.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.alloc(0),
      };
    case 'disallowed_txt':
      return {
        name: 'not_a_pdf.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('plain text file not allowed as pdf', 'utf8'),
      };
  }
}

export interface Appendix1VenueOverrides extends Record<string, unknown> {
  omitOptional?: boolean;
  regionCode?: RegionCode;
}

/**
 * Builds a complete 12-section Appendix 1 partner venue payload with clean round
 * KRW base rates for exact monetary verification. Set `omitOptional: true` to
 * strip the 2 optional sections (loading/parking & equipment) for EC-11 checks.
 */
export function buildAppendix1VenuePayload(
  overrides: Appendix1VenueOverrides = {},
): Record<string, unknown> {
  const { omitOptional = false, ...restOverrides } = overrides;
  const tag = uniqueTag('venue');

  const payload: Record<string, unknown> = {
    // Basic Info (Required)
    nameKo: `테스트아트홀_${tag}`,
    nameEn: `Test Art Hall ${tag}`,
    regionCode: 'CHUNGCHEONG',
    sido: '충청북도',
    sigungu: '청주시',
    roadAddress: '충청북도 청주시 서원구 흥덕로 69',
    detailAddress: '대공연동 1층',
    latitude: 36.6372,
    longitude: 127.4694,
    venueType: 'PRIVATE',
    genres: ['CONCERT', 'THEATER'],

    // Facility Specs (Required)
    totalSeats: 450,
    seatFloorBreakdown: { '1F': 300, '2F': 150 },
    hasAccessibleSeats: true,
    wheelchairSeats: 6,
    stageType: 'PROSCENIUM',
    stageWidthM: 14,
    stageDepthM: 12,
    stageHeightM: 16,
    battenCount: 24,
    dressingRoomCount: 4,
    dressingRoomCapacity: 24,
    hasRehearsalRoom: true,
    rehearsalRoomDetail: '대연습실 1실 (80㎡)',
    hasLobby: true,

    // Rental Conditions (Required)
    baseRates: [
      { dayType: 'WEEKDAY', timeSlot: 'MORNING', priceKrw: 300_000 },
      { dayType: 'WEEKDAY', timeSlot: 'AFTERNOON', priceKrw: 500_000 },
      { dayType: 'WEEKDAY', timeSlot: 'EVENING', priceKrw: 700_000 },
      { dayType: 'WEEKDAY', timeSlot: 'FULL_DAY', priceKrw: 1_350_000 },
      { dayType: 'WEEKDAY', timeSlot: 'LATE_NIGHT_SETUP', priceKrw: 250_000 },
      { dayType: 'WEEKEND', timeSlot: 'MORNING', priceKrw: 450_000 },
      { dayType: 'WEEKEND', timeSlot: 'AFTERNOON', priceKrw: 750_000 },
      { dayType: 'WEEKEND', timeSlot: 'EVENING', priceKrw: 1_000_000 },
      { dayType: 'WEEKEND', timeSlot: 'FULL_DAY', priceKrw: 2_000_000 },
      { dayType: 'WEEKEND', timeSlot: 'LATE_NIGHT_SETUP', priceKrw: 350_000 },
    ],
    ancillaryFees: [
      {
        category: 'HVAC',
        itemName: '냉난방비',
        unitType: 'PER_SESSION',
        unitPriceKrw: 100_000,
        isRequired: false,
      },
      {
        category: 'PIANO_TUNING',
        itemName: '피아노 조율비',
        unitType: 'FLAT',
        unitPriceKrw: 150_000,
        isRequired: false,
      },
    ],
    restrictions: {
      allowLateNightWork: true,
      noiseRestriction: '22시 이후 80dB 이하',
      allowFirePyro: false,
      allowConfetti: false,
      allowFoodBeverage: false,
      rentalPolicyText: '대관 규정 준수 필수',
      paymentDeadlineBusinessDays: 3,
    },
  };

  if (!omitOptional) {
    // Optional Loading/Parking Section
    payload.loadingDockHeightM = 4.2;
    payload.loadingDockWidthM = 3.5;
    payload.hasFreightElevator = true;
    payload.parkingCapacity = 120;

    // Optional Equipment Section
    payload.soundEquipment = 'L-Acoustics K2 Line Array, DiGiCo SD10 Console';
    payload.lightingEquipment = 'GrandMA3 Light, 48x Moving Head LED Wash';
    payload.videoEquipment = 'Barco 20K Laser Projector, 300-inch Screen';
  }

  return { ...payload, ...restOverrides };
}

function buildSegmentsForSlot(
  slotDate: string,
  timeSlot: TimeSlot,
): ScheduleSegmentInput[] {
  const tz = '+09:00';
  switch (timeSlot) {
    case 'MORNING':
      return [
        { phase: 'SETUP', startDatetime: `${slotDate}T09:00:00${tz}`, endDatetime: `${slotDate}T09:30:00${tz}`, notes: '무대 셋업' },
        { phase: 'REHEARSAL', startDatetime: `${slotDate}T09:30:00${tz}`, endDatetime: `${slotDate}T10:15:00${tz}`, notes: '리허설' },
        { phase: 'PERFORMANCE', startDatetime: `${slotDate}T10:15:00${tz}`, endDatetime: `${slotDate}T11:30:00${tz}`, notes: '본공연' },
        { phase: 'STRIKE', startDatetime: `${slotDate}T11:30:00${tz}`, endDatetime: `${slotDate}T12:00:00${tz}`, notes: '철수' },
      ];
    case 'AFTERNOON':
      return [
        { phase: 'SETUP', startDatetime: `${slotDate}T13:00:00${tz}`, endDatetime: `${slotDate}T13:45:00${tz}`, notes: '무대 셋업' },
        { phase: 'REHEARSAL', startDatetime: `${slotDate}T13:45:00${tz}`, endDatetime: `${slotDate}T14:30:00${tz}`, notes: '리허설' },
        { phase: 'PERFORMANCE', startDatetime: `${slotDate}T14:30:00${tz}`, endDatetime: `${slotDate}T16:15:00${tz}`, notes: '본공연' },
        { phase: 'STRIKE', startDatetime: `${slotDate}T16:15:00${tz}`, endDatetime: `${slotDate}T17:00:00${tz}`, notes: '철수' },
      ];
    case 'EVENING':
      return [
        { phase: 'SETUP', startDatetime: `${slotDate}T18:00:00${tz}`, endDatetime: `${slotDate}T18:45:00${tz}`, notes: '무대 셋업' },
        { phase: 'REHEARSAL', startDatetime: `${slotDate}T18:45:00${tz}`, endDatetime: `${slotDate}T19:30:00${tz}`, notes: '리허설' },
        { phase: 'PERFORMANCE', startDatetime: `${slotDate}T19:30:00${tz}`, endDatetime: `${slotDate}T21:15:00${tz}`, notes: '본공연' },
        { phase: 'STRIKE', startDatetime: `${slotDate}T21:15:00${tz}`, endDatetime: `${slotDate}T22:00:00${tz}`, notes: '철수' },
      ];
    case 'FULL_DAY':
      return [
        { phase: 'SETUP', startDatetime: `${slotDate}T09:00:00${tz}`, endDatetime: `${slotDate}T12:00:00${tz}`, notes: '전일 무대 셋업' },
        { phase: 'REHEARSAL', startDatetime: `${slotDate}T13:00:00${tz}`, endDatetime: `${slotDate}T16:00:00${tz}`, notes: '전일 리허설' },
        { phase: 'PERFORMANCE', startDatetime: `${slotDate}T18:00:00${tz}`, endDatetime: `${slotDate}T20:30:00${tz}`, notes: '전일 본공연' },
        { phase: 'STRIKE', startDatetime: `${slotDate}T20:30:00${tz}`, endDatetime: `${slotDate}T22:00:00${tz}`, notes: '전일 철수' },
      ];
    case 'LATE_NIGHT_SETUP': {
      const nextDate = addDaysYmd(slotDate, 1);
      return [
        { phase: 'SETUP', startDatetime: `${slotDate}T22:00:00${tz}`, endDatetime: `${slotDate}T23:00:00${tz}`, notes: '심야 셋업' },
        { phase: 'REHEARSAL', startDatetime: `${slotDate}T23:00:00${tz}`, endDatetime: `${slotDate}T23:50:00${tz}`, notes: '심야 리허설' },
        { phase: 'PERFORMANCE', startDatetime: `${slotDate}T23:50:00${tz}`, endDatetime: `${nextDate}T01:15:00${tz}`, notes: '심야 점검' },
        { phase: 'STRIKE', startDatetime: `${nextDate}T01:15:00${tz}`, endDatetime: `${nextDate}T02:00:00${tz}`, notes: '심야 철수' },
      ];
    }
  }
}

export function buildFourPhaseBookingPayload(
  opts: BookingPayloadOptions,
): BookingPayload {
  const tag = uniqueTag('perf');
  const payload: BookingPayload = {
    venueId: opts.venueId,
    performanceTitle: opts.performanceTitle ?? `전국투어 공연_${tag}`,
    performanceGenre: opts.performanceGenre ?? 'CONCERT',
    hostOrg: opts.hostOrg ?? '서울문화기획',
    organizerOrg: opts.organizerOrg ?? '전국투어프로덕션',
    organizerContact: opts.organizerContact ?? '010-1234-5678',
    expectedAudienceCount: opts.expectedAudienceCount ?? 250,
    slots: opts.slots ?? [{ slotDate: opts.slotDate, timeSlot: opts.timeSlot }],
    scheduleSegments:
      opts.scheduleSegments ?? buildSegmentsForSlot(opts.slotDate, opts.timeSlot),
  };

  if (opts.ancillaryItems && opts.ancillaryItems.length > 0) {
    payload.ancillaryItems = opts.ancillaryItems;
  }
  if (opts.tourPlanId !== undefined) {
    payload.tourPlanId = opts.tourPlanId;
  }
  return payload;
}

/**
 * Submits a booking application via POST /api/bookings multipart/form-data
 * attaching all 4 mandatory docs by default (or omitting specific `omitDocTypes`
 * for EC-11 negative validation tests).
 */
export async function submitCompleteBooking(
  plannerClient: BookingCreatorClientLike,
  opts: SubmitCompleteBookingOptions,
) {
  const payload = buildFourPhaseBookingPayload(opts);
  const allDocs = createFourMandatoryDocs(opts.docTag ?? uniqueTag('doc'));
  const omitSet = new Set<MandatoryDocType>(opts.omitDocTypes ?? []);

  const files: Record<string, UploadFilePayload> = {};
  for (const docType of MANDATORY_DOC_TYPES) {
    if (!omitSet.has(docType)) {
      files[docType] = opts.docsOverride?.[docType] ?? allDocs[docType];
    }
  }

  return plannerClient.createBooking(payload, files);
}
