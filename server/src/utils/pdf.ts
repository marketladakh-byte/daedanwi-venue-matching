import fs from 'node:fs';
import PDFDocument from 'pdfkit';
import type { AppConfig } from '../config/env.js';

export function registerKoreanFont(doc: PDFKit.PDFDocument, config: AppConfig): string {
  const fontPath = config.KOREAN_FONT_PATH;
  const fontName = config.KOREAN_FONT_NAME;
  if (fontPath && fs.existsSync(fontPath)) {
    try {
      if (fontPath.toLowerCase().endsWith('.ttc') && fontName) {
        doc.registerFont('KoreanBody', fontPath, fontName);
      } else {
        doc.registerFont('KoreanBody', fontPath);
      }
      doc.font('KoreanBody');
      return 'KoreanBody';
    } catch {
      try {
        doc.registerFont('KoreanBody', fontPath);
        doc.font('KoreanBody');
        return 'KoreanBody';
      } catch {
        // Fallback to Helvetica if font file cannot be parsed
      }
    }
  }
  doc.font('Helvetica');
  return 'Helvetica';
}

export async function renderPdfBuffer(
  config: AppConfig,
  renderFn: (doc: PDFKit.PDFDocument, fontKey: string) => void,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 48,
      info: {
        Title: '대단위전국매칭 공식 문서',
        Author: '대단위전국매칭 플랫폼',
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    try {
      const fontKey = registerKoreanFont(doc, config);
      renderFn(doc, fontKey);
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
