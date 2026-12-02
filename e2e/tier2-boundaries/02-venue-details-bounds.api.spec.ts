import { expect, test } from '@playwright/test';
import {
  assertErrorEnvelope,
  createAnonymousClient,
  createApprovedTestVenue,
  expectStatus,
  extractBooking,
  extractId,
  extractList,
  extractVenue,
  findCheongjuVenue,
  findVenuesByPartner,
  loginAs,
} from '../helpers/api';
import {
  buildAppendix1VenuePayload,
  createInvalidFile,
  createMinimalPdfBuffer,
  submitCompleteBooking,
} from '../helpers/fixtures';
import { allocateDate, uniqueTag } from '../helpers/slotAllocator';

test.describe('Tier 2 Boundaries — Venue Details, Equipment PDF & Pricing (F-04, F-05, F-06)', () => {
  test('T2-F04-01: GET /api/venues/:id returns 404 error envelope for non-existent venue', async () => {
    const anon = await createAnonymousClient();
    try {
      const res = await anon.getVenue('non-existent-venue-999999');
      assertErrorEnvelope(res, 404, 'T2-F04-01 missing venue');
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F04-02: EC-19 direct GET on unapproved PENDING venue is blocked (403/404) for anonymous and planner', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const { client: planner1 } = await loginAs('planner1');
    const anon = await createAnonymousClient();
    try {
      const createRes = await partner1.createPartnerVenue(
        buildAppendix1VenuePayload({
          nameKo: `미승인상세차단_${uniqueTag('t2f0402')}`,
        }),
      );
      expectStatus(createRes, [200, 201], 'T2-F04-02 create pending venue');
      const pendingId = extractId(createRes.body);

      const anonRes = await anon.getVenue(pendingId);
      assertErrorEnvelope(anonRes, [403, 404], 'T2-F04-02 anon pending venue GET');

      const plannerRes = await planner1.getVenue(pendingId);
      assertErrorEnvelope(
        plannerRes,
        [403, 404],
        'T2-F04-02 planner pending venue GET',
      );
    } finally {
      await partner1.dispose();
      await planner1.dispose();
      await anon.dispose();
    }
  });

  test('T2-F04-03: direct GET on Admin-SUSPENDED venue returns 403/404 for anonymous visitor', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const { client: admin } = await loginAs('admin');
    const anon = await createAnonymousClient();
    try {
      const { venueId } = await createApprovedTestVenue(partner1, admin, {
        nameKo: `중단공연장_${uniqueTag('t2f0403')}`,
      });

      const suspendRes = await admin.approveVenue(venueId, {
        status: 'SUSPENDED',
        reason: '안전점검 일시중단',
      });
      expectStatus(suspendRes, 200, 'T2-F04-03 suspend venue');

      const detailRes = await anon.getVenue(venueId);
      assertErrorEnvelope(detailRes, [403, 404], 'T2-F04-03 suspended venue GET');
    } finally {
      await partner1.dispose();
      await admin.dispose();
      await anon.dispose();
    }
  });

  test('T2-F04-04: approved venue registered without optional loading/parking/equipment fields renders cleanly', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const { client: admin } = await loginAs('admin');
    const anon = await createAnonymousClient();
    let venueId: string | null = null;
    try {
      const nameKo = `선택필드생략홀_${uniqueTag('t2f0404')}`;
      const created = await createApprovedTestVenue(partner1, admin, {
        nameKo,
        omitOptional: true,
      });
      venueId = created.venueId;

      const res = await anon.getVenue(venueId);
      expectStatus(res, 200, 'T2-F04-04 get minimal venue');
      const venue = extractVenue(res.body);
      expect(String(venue.nameKo ?? venue.name_ko)).toBe(nameKo);
      expect(Number(venue.totalSeats ?? venue.total_seats)).toBe(450);

      const loadingHeight = venue.loadingDockHeightM ?? venue.loading_dock_height_m;
      expect(
        loadingHeight === null ||
          loadingHeight === undefined ||
          typeof loadingHeight === 'number',
      ).toBe(true);
      const eqPdf = venue.equipmentPdfPath ?? venue.equipment_pdf_path ?? null;
      expect(eqPdf === null || eqPdf === '').toBe(true);
    } finally {
      if (venueId) {
        await admin.approveVenue(venueId, {
          status: 'SUSPENDED',
          reason: 'T2-F04-04 cleanup',
        });
      }
      await partner1.dispose();
      await admin.dispose();
      await anon.dispose();
    }
  });

  test('T2-F04-05: path-traversal style venue ID returns 400/404 with zero filesystem or stack trace leak', async () => {
    const anon = await createAnonymousClient();
    try {
      const res = await anon.rawRequest('GET', '/api/venues/..%2F..%2Fetc%2Fpasswd');
      expect([400, 404]).toContain(res.status);
      expect(res.rawText).not.toContain('root:x:0:0');
      expect(res.rawText).not.toMatch(/\bat\s+\S+\s+\(\/.*:\d+:\d+\)/);
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F05-01: GET /api/venues/:id/equipment-pdf returns 404 when no PDF is registered', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const { client: admin } = await loginAs('admin');
    const anon = await createAnonymousClient();
    let venueId: string | null = null;
    try {
      const created = await createApprovedTestVenue(partner1, admin, {
        nameKo: `무장비PDF홀_${uniqueTag('t2f0501')}`,
      });
      venueId = created.venueId;

      const pdfRes = await anon.getVenueEquipmentPdf(venueId);
      assertErrorEnvelope(pdfRes, 404, 'T2-F05-01 missing equipment PDF');
    } finally {
      if (venueId) {
        await admin.approveVenue(venueId, {
          status: 'SUSPENDED',
          reason: 'T2-F05-01 cleanup',
        });
      }
      await partner1.dispose();
      await admin.dispose();
      await anon.dispose();
    }
  });

  test('T2-F05-02: GET /api/venues/nonexistent-id-999/equipment-pdf returns 404', async () => {
    const anon = await createAnonymousClient();
    try {
      const res = await anon.getVenueEquipmentPdf('nonexistent-id-999');
      assertErrorEnvelope(res, 404, 'T2-F05-02 nonexistent venue equipment PDF');
    } finally {
      await anon.dispose();
    }
  });

  test('T2-F05-03: POST /api/partner/venues/:id/equipment-pdf rejects non-PDF (.txt and .exe) uploads', async () => {
    const { client: partner1 } = await loginAs('partner1');
    try {
      const createRes = await partner1.createPartnerVenue(
        buildAppendix1VenuePayload({
          nameKo: `PDF검증홀_${uniqueTag('t2f0503')}`,
        }),
      );
      expectStatus(createRes, [200, 201], 'T2-F05-03 create venue');
      const venueId = extractId(createRes.body);

      const txtRes = await partner1.uploadVenueEquipmentPdf(
        venueId,
        createInvalidFile('disallowed_txt'),
      );
      assertErrorEnvelope(txtRes, [400, 422], 'T2-F05-03 upload txt as equipment PDF');

      const exeRes = await partner1.uploadVenueEquipmentPdf(
        venueId,
        createInvalidFile('disallowed_exe'),
      );
      assertErrorEnvelope(exeRes, [400, 422], 'T2-F05-03 upload exe as equipment PDF');
    } finally {
      await partner1.dispose();
    }
  });

  test('T2-F05-04: EC-18 cross-tenant partner2 cannot upload equipment PDF to partner1 venue (403)', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const { client: partner2 } = await loginAs('partner2');
    try {
      const p1Venues = await findVenuesByPartner(partner1);
      expect(p1Venues.length).toBeGreaterThan(0);
      const targetVenueId = extractId(p1Venues[0]);

      const res = await partner2.uploadVenueEquipmentPdf(targetVenueId, {
        name: 'idor_attempt.pdf',
        mimeType: 'application/pdf',
        buffer: createMinimalPdfBuffer('IDOR Equipment PDF'),
      });
      assertErrorEnvelope(res, 403, 'T2-F05-04 cross-tenant PDF upload');
    } finally {
      await partner1.dispose();
      await partner2.dispose();
    }
  });

  test('T2-F05-05: equipment PDF upload requires PARTNER role (401 anonymous, 403 planner)', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const anon = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(anon);
      const venueId = extractId(cheongju);
      const validPdf = {
        name: 'unauth.pdf',
        mimeType: 'application/pdf',
        buffer: createMinimalPdfBuffer('Unauthorized Upload'),
      };

      const anonRes = await anon.uploadVenueEquipmentPdf(venueId, validPdf);
      assertErrorEnvelope(anonRes, 401, 'T2-F05-05 anonymous equipment PDF upload');

      const plannerRes = await planner1.uploadVenueEquipmentPdf(venueId, validPdf);
      assertErrorEnvelope(plannerRes, 403, 'T2-F05-05 planner equipment PDF upload');
    } finally {
      await planner1.dispose();
      await anon.dispose();
    }
  });

  test('T2-F06-01: POST /api/partner/venues rejects negative baseRates[].priceKrw', async () => {
    const { client: partner1 } = await loginAs('partner1');
    try {
      const payload = buildAppendix1VenuePayload({
        nameKo: `음수단가홀_${uniqueTag('t2f0601')}`,
      });
      const baseRates = payload.baseRates as Array<Record<string, unknown>>;
      baseRates[0].priceKrw = -50_000;

      const res = await partner1.createPartnerVenue(payload);
      assertErrorEnvelope(res, [400, 422], 'T2-F06-01 negative baseRate');
    } finally {
      await partner1.dispose();
    }
  });

  test('T2-F06-02: POST /api/partner/venues rejects negative ancillaryFees[].unitPriceKrw', async () => {
    const { client: partner1 } = await loginAs('partner1');
    try {
      const payload = buildAppendix1VenuePayload({
        nameKo: `음수부대홀_${uniqueTag('t2f0602')}`,
      });
      const ancillaryFees = payload.ancillaryFees as Array<Record<string, unknown>>;
      ancillaryFees[0].unitPriceKrw = -1_000;

      const res = await partner1.createPartnerVenue(payload);
      assertErrorEnvelope(res, [400, 422], 'T2-F06-02 negative ancillaryFee');
    } finally {
      await partner1.dispose();
    }
  });

  test('T2-F06-03: POST /api/bookings rejects nonexistent ancillary feeId and zero/negative quantities', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const slotDate = allocateDate('T2', 0, 'WEEKDAY');
    try {
      const cheongju = await findCheongjuVenue(planner1);
      const venueId = extractId(cheongju);
      const detailRes = await planner1.getVenue(venueId);
      expectStatus(detailRes, 200, 'T2-F06-03 get cheongju detail');
      const venue = extractVenue(detailRes.body);
      const ancillaryFees = extractList(venue, 'ancillaryFees', 'ancillary_fees');
      const validFeeId = ancillaryFees.length > 0 ? extractId(ancillaryFees[0]) : '1';

      const badIdRes = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
        ancillaryItems: [{ feeId: 'nonexistent-fee-id-999999', quantity: 1 }],
      });
      assertErrorEnvelope(badIdRes, [400, 422], 'T2-F06-03 nonexistent feeId');

      const zeroQtyRes = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
        ancillaryItems: [{ feeId: validFeeId, quantity: 0 }],
      });
      assertErrorEnvelope(zeroQtyRes, [400, 422], 'T2-F06-03 zero quantity');

      const negQtyRes = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
        ancillaryItems: [{ feeId: validFeeId, quantity: -2 }],
      });
      assertErrorEnvelope(negQtyRes, [400, 422], 'T2-F06-03 negative quantity');
    } finally {
      await planner1.dispose();
    }
  });

  test('T2-F06-04: POST /api/bookings rejects cross-venue ancillary feeId belonging to another venue', async () => {
    const { client: planner1 } = await loginAs('planner1');
    const { client: partner2 } = await loginAs('partner2');
    const slotDate = allocateDate('T2', 1, 'WEEKDAY');
    try {
      const cheongju = await findCheongjuVenue(planner1);
      const cheongjuId = extractId(cheongju);

      const p2Venues = await findVenuesByPartner(partner2);
      expect(p2Venues.length).toBeGreaterThan(0);

      let foreignFeeId: string | null = null;
      for (const v of p2Venues) {
        const vid = extractId(v);
        if (vid === cheongjuId) continue;
        const dRes = await planner1.getVenue(vid);
        if (!dRes.ok) continue;
        const fees = extractList(extractVenue(dRes.body), 'ancillaryFees', 'ancillary_fees');
        if (fees.length > 0) {
          foreignFeeId = extractId(fees[0]);
          break;
        }
      }
      expect(foreignFeeId).toBeTruthy();

      const res = await submitCompleteBooking(planner1, {
        venueId: cheongjuId,
        slotDate,
        timeSlot: 'EVENING',
        ancillaryItems: [{ feeId: foreignFeeId!, quantity: 1 }],
      });
      assertErrorEnvelope(res, [400, 422], 'T2-F06-04 cross-venue ancillary feeId');
    } finally {
      await planner1.dispose();
      await partner2.dispose();
    }
  });

  test('T2-F06-05: A-09 odd KRW rates compute exact integer VAT (10%) and deposit (30%) rounding', async () => {
    const { client: partner1 } = await loginAs('partner1');
    const { client: admin } = await loginAs('admin');
    const { client: planner1 } = await loginAs('planner1');
    const slotDate = allocateDate('T2', 2, 'WEEKDAY');
    let venueId: string | null = null;

    try {
      const created = await createApprovedTestVenue(partner1, admin, {
        nameKo: `단수반올림홀_${uniqueTag('t2f0605')}`,
        baseRates: [
          { dayType: 'WEEKDAY', timeSlot: 'MORNING', priceKrw: 12_345 },
          { dayType: 'WEEKDAY', timeSlot: 'AFTERNOON', priceKrw: 12_345 },
          { dayType: 'WEEKDAY', timeSlot: 'EVENING', priceKrw: 12_345 },
          { dayType: 'WEEKDAY', timeSlot: 'FULL_DAY', priceKrw: 37_035 },
          { dayType: 'WEEKDAY', timeSlot: 'LATE_NIGHT_SETUP', priceKrw: 12_345 },
          { dayType: 'WEEKEND', timeSlot: 'MORNING', priceKrw: 15_555 },
          { dayType: 'WEEKEND', timeSlot: 'AFTERNOON', priceKrw: 15_555 },
          { dayType: 'WEEKEND', timeSlot: 'EVENING', priceKrw: 15_555 },
          { dayType: 'WEEKEND', timeSlot: 'FULL_DAY', priceKrw: 46_665 },
          { dayType: 'WEEKEND', timeSlot: 'LATE_NIGHT_SETUP', priceKrw: 15_555 },
        ],
        ancillaryFees: [
          {
            category: 'HVAC',
            itemName: '정밀 냉난방비',
            unitType: 'FLAT',
            unitPriceKrw: 6_789,
            isRequired: false,
          },
        ],
      });
      venueId = created.venueId;
      const fees = extractList(created.venue, 'ancillaryFees', 'ancillary_fees');
      expect(fees.length).toBeGreaterThan(0);
      const feeId = extractId(fees[0]);

      const bookingRes = await submitCompleteBooking(planner1, {
        venueId,
        slotDate,
        timeSlot: 'AFTERNOON',
        ancillaryItems: [{ feeId, quantity: 1 }],
      });
      expectStatus(bookingRes, 201, 'T2-F06-05 create odd-rate booking');
      const booking = extractBooking(bookingRes.body);

      const baseFeeKrw = Number(booking.baseFeeKrw ?? booking.base_fee_krw);
      const ancillaryFeeKrw = Number(
        booking.ancillaryFeeKrw ?? booking.ancillary_fee_krw,
      );
      const vatKrw = Number(booking.vatKrw ?? booking.vat_krw);
      const totalFeeKrw = Number(booking.totalFeeKrw ?? booking.total_fee_krw);
      const depositFeeKrw = Number(
        booking.depositFeeKrw ?? booking.deposit_fee_krw,
      );

      expect(baseFeeKrw).toBe(12_345);
      expect(ancillaryFeeKrw).toBe(6_789);
      expect(vatKrw).toBe(1_913); // Math.round(19134 * 0.1)
      expect(totalFeeKrw).toBe(21_047); // 19134 + 1913
      expect(depositFeeKrw).toBe(6_314); // Math.round(21047 * 0.3)

      for (const amt of [baseFeeKrw, ancillaryFeeKrw, vatKrw, totalFeeKrw, depositFeeKrw]) {
        expect(Number.isInteger(amt)).toBe(true);
      }
    } finally {
      if (venueId) {
        await admin.approveVenue(venueId, {
          status: 'SUSPENDED',
          reason: 'T2-F06-05 cleanup',
        });
      }
      await partner1.dispose();
      await admin.dispose();
      await planner1.dispose();
    }
  });
});
