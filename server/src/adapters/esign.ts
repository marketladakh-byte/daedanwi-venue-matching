import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config/env.js';
import { renderPdfBuffer } from '../utils/pdf.js';

export interface SignContractRequest {
  bookingId: number;
  applicationNo: string;
  venueNameKo: string;
  venueRoadAddress: string;
  performanceTitle: string;
  hostOrg: string;
  organizerOrg: string;
  slotsSummary: string;
  baseFeeKrw: number;
  ancillaryFeeKrw: number;
  vatKrw: number;
  totalFeeKrw: number;
  depositFeeKrw: number;
  signerName: string;
  signatureData: string;
  signedAtIso: string;
}

export interface SignedContractArtifact {
  provider: 'MODUSIGN_SANDBOX';
  externalDocumentId: string;
  contractHashSha256: string;
  relativePdfPath: string;
  absolutePdfPath: string;
  fileSizeBytes: number;
}

export interface ESignAdapter {
  createAndSignContract(req: SignContractRequest): Promise<SignedContractArtifact>;
}

export class ModusignSandboxAdapter implements ESignAdapter {
  constructor(private readonly config: AppConfig) {}

  async createAndSignContract(req: SignContractRequest): Promise<SignedContractArtifact> {
    const externalDocumentId = `MODUSIGN-${req.bookingId}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

    const pdfBuffer = await renderPdfBuffer(this.config, (doc) => {
      doc.fontSize(18).text('공연장 대관 표준 전자계약서', { align: 'center' });
      doc.moveDown(0.5);
      doc.fontSize(10).text(`전자문서 ID: ${externalDocumentId}`, { align: 'right' });
      doc.text(`신청번호: ${req.applicationNo}`, { align: 'right' });
      doc.moveDown(1);

      doc.fontSize(12).text('1. 대관 공연장 및 공연 정보');
      doc.moveDown(0.3);
      doc.fontSize(10);
      doc.text(`• 공연장명: ${req.venueNameKo}`);
      doc.text(`• 소재지: ${req.venueRoadAddress}`);
      doc.text(`• 공연명: ${req.performanceTitle}`);
      doc.text(`• 주최 / 주관: ${req.hostOrg} / ${req.organizerOrg}`);
      doc.text(`• 대관 일정: ${req.slotsSummary}`);
      doc.moveDown(1);

      doc.fontSize(12).text('2. 대관료 및 결제 조건');
      doc.moveDown(0.3);
      doc.fontSize(10);
      doc.text(`• 기본 대관료: ${req.baseFeeKrw.toLocaleString('ko-KR')}원`);
      doc.text(`• 부대설비 사용료: ${req.ancillaryFeeKrw.toLocaleString('ko-KR')}원`);
      doc.text(`• 부가가치세(VAT 10%): ${req.vatKrw.toLocaleString('ko-KR')}원`);
      doc.text(`• 총 대관료 합계: ${req.totalFeeKrw.toLocaleString('ko-KR')}원`);
      doc.text(`• 계약 보증금(30%): ${req.depositFeeKrw.toLocaleString('ko-KR')}원`);
      doc.moveDown(1);

      doc.fontSize(12).text('3. 전자서명 확인');
      doc.moveDown(0.3);
      doc.fontSize(10);
      doc.text('임차인(공연 기획자)은 상기 공연장 대관 규정 및 결제 기한 조건을 확인하고 이에 동의합니다.');
      doc.moveDown(0.5);
      doc.text(`• 서명자 성명: ${req.signerName}`);
      doc.text(`• 서명 일시(UTC): ${req.signedAtIso}`);
      doc.text(`• 전자서명 검증 토큰: ${crypto.createHash('sha256').update(req.signatureData).digest('hex').slice(0, 32)}`);
    });

    const contractHashSha256 = crypto.createHash('sha256').update(pdfBuffer).digest('hex');
    const contractsDir = path.resolve(this.config.UPLOAD_DIR, 'contracts');
    fs.mkdirSync(contractsDir, { recursive: true });
    const filename = `contract_${req.bookingId}_${crypto.randomBytes(6).toString('hex')}.pdf`;
    const absolutePdfPath = path.join(contractsDir, filename);
    fs.writeFileSync(absolutePdfPath, pdfBuffer);

    return {
      provider: 'MODUSIGN_SANDBOX',
      externalDocumentId,
      contractHashSha256,
      relativePdfPath: path.join('contracts', filename),
      absolutePdfPath,
      fileSizeBytes: pdfBuffer.length,
    };
  }
}
