import { Buffer } from 'node:buffer';
import zlib from 'node:zlib';

/**
 * Pure Node.js (.xlsx OOXML & .pdf Korean font) binary export validators.
 * Zero third-party npm dependencies — imports ONLY node:zlib and node:buffer.
 */

export interface ParsedXlsx {
  entries: string[];
  files: Map<string, string>;
  sharedStrings: string[];
  sheetPaths: string[];
  sheetPath: string;
  sheetXml: string;
  cellTexts: string[];
  fullText: string;
}

export interface XlsxAssertionOptions {
  mustContain?: string[];
  mustNotContain?: string[];
  requireNoReplacementChar?: boolean;
}

export interface ParsedPdf {
  byteLength: number;
  pdfVersion: string;
  hasHeader: boolean;
  hasEof: boolean;
  hasFontDescriptor: boolean;
  hasEmbeddedFontStream: boolean;
  embeddedFontMarkers: string[];
  pageCount: number;
  fontNames: string[];
  inflatedStreamCount: number;
  extractedText: string;
  metadataText: string;
}

export interface KoreanPdfAssertionOptions {
  minBytes?: number;
  requireEmbeddedFont?: boolean;
  expectedTokens?: string[];
  forbiddenTokens?: string[];
}

const ZIP_LOCAL_HEADER_SIG = 0x04034b50; // PK\x03\x04
const ZIP_CENTRAL_DIR_SIG = 0x02014b50; // PK\x01\x02
const ZIP_EOCD_SIG = 0x06054b50; // PK\x05\x06

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_m, dec: string) =>
      String.fromCodePoint(parseInt(dec, 10)),
    )
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseSharedStringsXml(xml: string): string[] {
  const results: string[] = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const siBody = siMatch[1];
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tMatch: RegExpExecArray | null;
    let combined = '';
    while ((tMatch = tRegex.exec(siBody)) !== null) {
      combined += decodeXmlEntities(tMatch[1]);
    }
    results.push(combined);
  }
  return results;
}

function extractSheetCellTexts(sheetXml: string, sharedStrings: string[]): string[] {
  const texts: string[] = [];
  const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
  let cellMatch: RegExpExecArray | null;
  while ((cellMatch = cellRegex.exec(sheetXml)) !== null) {
    const attrs = cellMatch[1];
    const body = cellMatch[2];
    const typeMatch = /\bt="([^"]+)"/.exec(attrs);
    const cellType = typeMatch ? typeMatch[1] : '';

    if (cellType === 's') {
      const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
      if (vMatch) {
        const idx = Number.parseInt(vMatch[1].trim(), 10);
        if (Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length) {
          texts.push(sharedStrings[idx]);
        }
      }
    } else if (cellType === 'inlineStr') {
      const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let tMatch: RegExpExecArray | null;
      let inlineText = '';
      while ((tMatch = tRegex.exec(body)) !== null) {
        inlineText += decodeXmlEntities(tMatch[1]);
      }
      if (inlineText.length > 0) {
        texts.push(inlineText);
      }
    } else {
      const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
      if (vMatch) {
        const val = decodeXmlEntities(vMatch[1].trim());
        if (val.length > 0) {
          texts.push(val);
        }
      }
    }
  }
  return texts;
}

/**
 * Parses and validates an .xlsx (OOXML ZIP) buffer, supporting both standard
 * ZIP archives and streaming ZIPs produced by exceljs (bit 3 data descriptors,
 * reading authoritative sizes from the Central Directory).
 */
export function parseAndValidateXlsx(buf: Buffer): ParsedXlsx {
  if (!Buffer.isBuffer(buf) || buf.length < 200) {
    throw new Error(
      `Invalid .xlsx buffer: expected Buffer of length >= 200, received ${
        Buffer.isBuffer(buf) ? buf.length : typeof buf
      } bytes`,
    );
  }

  if (buf.readUInt32LE(0) !== ZIP_LOCAL_HEADER_SIG) {
    throw new Error(
      `Invalid .xlsx ZIP magic bytes: expected 0x04034b50 (PK\\x03\\x04), got 0x${buf
        .readUInt32LE(0)
        .toString(16)}`,
    );
  }

  // Locate End of Central Directory (EOCD) scanning backwards from EOF.
  const minEocdOffset = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minEocdOffset; i -= 1) {
    if (buf.readUInt32LE(i) === ZIP_EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid .xlsx ZIP: End of Central Directory (EOCD) signature not found');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (totalEntries === 0 || cdOffset + cdSize > eocdOffset) {
    throw new Error(
      `Invalid .xlsx Central Directory bounds: entries=${totalEntries}, cdOffset=${cdOffset}, cdSize=${cdSize}, eocdOffset=${eocdOffset}`,
    );
  }

  const entries: string[] = [];
  const files = new Map<string, string>();
  let cursor = cdOffset;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > buf.length) {
      throw new Error(`Truncated Central Directory at entry ${idx}`);
    }
    const sig = buf.readUInt32LE(cursor);
    if (sig !== ZIP_CENTRAL_DIR_SIG) {
      throw new Error(
        `Invalid Central Directory entry signature at offset ${cursor}: 0x${sig.toString(16)}`,
      );
    }

    const compressionMethod = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const fileNameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const fileName = buf
      .subarray(cursor + 46, cursor + 46 + fileNameLen)
      .toString('utf8');
    entries.push(fileName);

    cursor += 46 + fileNameLen + extraLen + commentLen;

    // Skip directory markers
    if (fileName.endsWith('/')) {
      continue;
    }

    if (localHeaderOffset + 30 > buf.length) {
      throw new Error(`Invalid local header offset for ZIP entry "${fileName}"`);
    }
    const localSig = buf.readUInt32LE(localHeaderOffset);
    if (localSig !== ZIP_LOCAL_HEADER_SIG) {
      throw new Error(
        `Invalid local file header signature for "${fileName}": 0x${localSig.toString(16)}`,
      );
    }

    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;

    if (dataEnd > buf.length) {
      throw new Error(
        `ZIP entry "${fileName}" data exceeds buffer bounds (${dataEnd} > ${buf.length})`,
      );
    }

    const compressedSlice = buf.subarray(dataStart, dataEnd);
    let inflated: Buffer;
    if (compressionMethod === 0) {
      inflated = compressedSlice;
    } else if (compressionMethod === 8) {
      inflated = zlib.inflateRawSync(compressedSlice);
    } else {
      throw new Error(
        `Unsupported ZIP compression method ${compressionMethod} for "${fileName}"`,
      );
    }

    if (fileName.endsWith('.xml') || fileName.endsWith('.rels')) {
      files.set(fileName, inflated.toString('utf8'));
    }
  }

  if (!files.has('[Content_Types].xml')) {
    throw new Error('Invalid .xlsx OOXML: missing [Content_Types].xml');
  }
  if (!files.has('xl/workbook.xml')) {
    throw new Error('Invalid .xlsx OOXML: missing xl/workbook.xml');
  }

  const sheetPaths = entries
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
    .sort();
  if (sheetPaths.length === 0) {
    throw new Error('Invalid .xlsx OOXML: no xl/worksheets/sheet*.xml found');
  }

  const primarySheetPath = files.has('xl/worksheets/sheet1.xml')
    ? 'xl/worksheets/sheet1.xml'
    : sheetPaths[0];
  const primarySheetXml = files.get(primarySheetPath) ?? '';

  const sharedStringsXml = files.get('xl/sharedStrings.xml');
  const sharedStrings = sharedStringsXml
    ? parseSharedStringsXml(sharedStringsXml)
    : [];

  const cellTexts: string[] = [];
  for (const sp of sheetPaths) {
    const xml = files.get(sp);
    if (xml) {
      cellTexts.push(...extractSheetCellTexts(xml, sharedStrings));
    }
  }

  const fullText = [...sharedStrings, ...cellTexts].join('\n');

  return {
    entries,
    files,
    sharedStrings,
    sheetPaths,
    sheetPath: primarySheetPath,
    sheetXml: primarySheetXml,
    cellTexts,
    fullText,
  };
}

export function assertXlsxContent(
  parsed: ParsedXlsx,
  opts: XlsxAssertionOptions,
): void {
  const {
    mustContain = [],
    mustNotContain = [],
    requireNoReplacementChar = true,
  } = opts;

  if (requireNoReplacementChar && parsed.fullText.includes('\uFFFD')) {
    throw new Error(
      'XLSX content contains UTF-8 replacement character (U+FFFD), indicating broken Korean encoding',
    );
  }

  for (const expected of mustContain) {
    if (!parsed.fullText.includes(expected)) {
      throw new Error(
        `XLSX content missing expected text: "${expected}". Extracted sample: ${parsed.fullText.slice(0, 400)}`,
      );
    }
  }

  for (const forbidden of mustNotContain) {
    if (parsed.fullText.includes(forbidden)) {
      throw new Error(
        `XLSX content leaked forbidden text: "${forbidden}"`,
      );
    }
  }
}

function decodeUtf16BeHex(hex: string): string {
  const clean = hex.replace(/\s+/g, '');
  if (clean.length < 2 || clean.length % 2 !== 0) {
    return '';
  }
  const bytes = Buffer.from(clean, 'hex');
  // Strip optional UTF-16BE BOM (FE FF)
  const start =
    bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff ? 2 : 0;
  let out = '';
  for (let i = start; i + 1 < bytes.length; i += 2) {
    const codeUnit = (bytes[i] << 8) | bytes[i + 1];
    if (codeUnit !== 0) {
      out += String.fromCharCode(codeUnit);
    }
  }
  return out;
}

function parseToUnicodeCMap(cmapText: string): Map<string, string> {
  const map = new Map<string, string>();

  // beginbfchar ... endbfchar: <srcHex> <dstUtf16BeHex>
  const bfcharBlocks = cmapText.matchAll(
    /beginbfchar([\s\S]*?)endbfchar/g,
  );
  for (const block of bfcharBlocks) {
    const pairs = block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g);
    for (const pair of pairs) {
      const key = pair[1].toUpperCase();
      const val = decodeUtf16BeHex(pair[2]);
      if (val) {
        map.set(key, val);
      }
    }
  }

  // beginbfrange ... endbfrange: <start> <end> <dstStart>
  const bfrangeBlocks = cmapText.matchAll(
    /beginbfrange([\s\S]*?)endbfrange/g,
  );
  for (const block of bfrangeBlocks) {
    const ranges = block[1].matchAll(
      /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g,
    );
    for (const r of ranges) {
      const start = parseInt(r[1], 16);
      const end = parseInt(r[2], 16);
      const dstStart = parseInt(r[3], 16);
      const keyWidth = r[1].length;
      if (end - start <= 1024) {
        for (let code = start; code <= end; code += 1) {
          const key = code.toString(16).toUpperCase().padStart(keyWidth, '0');
          const unicode = dstStart + (code - start);
          try {
            map.set(key, String.fromCodePoint(unicode));
          } catch {
            // Skip invalid codepoints
          }
        }
      }
    }
  }

  return map;
}

function decodePdfLiteralString(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

function extractRawPdfStreams(buf: Buffer): Buffer[] {
  const streams: Buffer[] = [];
  const streamToken = Buffer.from('stream');
  const endstreamToken = Buffer.from('endstream');
  let offset = 0;

  while (offset < buf.length) {
    const idx = buf.indexOf(streamToken, offset);
    if (idx < 0) break;

    // Ensure 'stream' is not part of 'endstream'
    if (idx >= 3 && buf.subarray(idx - 3, idx).toString('ascii') === 'end') {
      offset = idx + streamToken.length;
      continue;
    }

    let dataStart = idx + streamToken.length;
    if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) {
      dataStart += 2;
    } else if (buf[dataStart] === 0x0a) {
      dataStart += 1;
    } else {
      offset = idx + streamToken.length;
      continue;
    }

    const endIdx = buf.indexOf(endstreamToken, dataStart);
    if (endIdx < 0) break;

    let dataEnd = endIdx;
    while (
      dataEnd > dataStart &&
      (buf[dataEnd - 1] === 0x0a || buf[dataEnd - 1] === 0x0d)
    ) {
      dataEnd -= 1;
    }

    streams.push(buf.subarray(dataStart, dataEnd));
    offset = endIdx + endstreamToken.length;
  }

  return streams;
}

/**
 * Parses and validates a PDF binary buffer, checking %PDF- header, %%EOF trailer,
 * embedded TrueType/CID font descriptors (anti-tofu check for Korean Hangul),
 * and extracting Flate-compressed text/ToUnicode/UTF-16BE metadata streams.
 */
export function parseAndValidatePdf(
  buf: Buffer,
  opts?: { minBytes?: number },
): ParsedPdf {
  const minBytes = opts?.minBytes ?? 1024;
  if (!Buffer.isBuffer(buf) || buf.length < minBytes) {
    throw new Error(
      `Invalid PDF buffer: expected >= ${minBytes} bytes, got ${
        Buffer.isBuffer(buf) ? buf.length : typeof buf
      }`,
    );
  }

  const head = buf.subarray(0, 16).toString('ascii');
  const hasHeader = head.startsWith('%PDF-');
  if (!hasHeader) {
    throw new Error(`Invalid PDF header: starts with "${head.slice(0, 8)}"`);
  }
  const verMatch = /^%PDF-(\d+\.\d+)/.exec(head);
  const pdfVersion = verMatch ? verMatch[1] : 'unknown';

  const tail = buf
    .subarray(Math.max(0, buf.length - 256))
    .toString('ascii');
  const hasEof = tail.includes('%%EOF');
  if (!hasEof) {
    throw new Error('Invalid PDF trailer: missing %%EOF marker');
  }

  const latin1 = buf.toString('latin1');
  const hasFontDescriptor = /\/FontDescriptor\b/.test(latin1);

  const markerCandidates = [
    '/FontFile2',
    '/FontFile3',
    '/CIDFontType2',
    '/CIDFontType0',
    '/Type0',
    '/Identity-H',
  ];
  const embeddedFontMarkers = markerCandidates.filter((m) =>
    latin1.includes(m),
  );
  const hasEmbeddedFontStream = embeddedFontMarkers.length > 0;

  // Count individual /Type /Page dictionaries (excluding /Type /Pages)
  const pageMatches = latin1.match(/\/Type\s*\/Page\b(?!s)/g);
  const pageCount = pageMatches ? pageMatches.length : 0;

  const fontNameSet = new Set<string>();
  for (const match of latin1.matchAll(/\/BaseFont\s*\/([^\s/[\]()<>]+)/g)) {
    fontNameSet.add(match[1]);
  }

  // Extract metadata strings (/Title, /Subject, /Author) including UTF-16BE BOM hex/literal
  const metadataPieces: string[] = [];
  for (const metaMatch of latin1.matchAll(
    /\/(?:Title|Subject|Author)\s*(?:<([0-9a-fA-F]+)>|\(([^)]*)\))/g,
  )) {
    if (metaMatch[1]) {
      const decoded = decodeUtf16BeHex(metaMatch[1]);
      if (decoded) metadataPieces.push(decoded);
    } else if (metaMatch[2]) {
      const raw = metaMatch[2];
      if (raw.startsWith('\xfe\xff')) {
        const hex = Buffer.from(raw, 'latin1').toString('hex');
        metadataPieces.push(decodeUtf16BeHex(hex));
      } else {
        metadataPieces.push(decodePdfLiteralString(raw));
      }
    }
  }

  // Inflate Flate streams and decode ToUnicode + text operators
  const rawStreams = extractRawPdfStreams(buf);
  const decodedStreams: string[] = [];
  let inflatedStreamCount = 0;

  for (const raw of rawStreams) {
    try {
      const inflated = zlib.inflateSync(raw);
      inflatedStreamCount += 1;
      decodedStreams.push(inflated.toString('latin1'));
    } catch {
      // Non-Flate or font/image stream; include plain text streams if small & printable
      if (raw.length <= 65536) {
        const asText = raw.toString('latin1');
        if (
          asText.includes('BT') ||
          asText.includes('beginbfchar') ||
          asText.includes('beginbfrange')
        ) {
          decodedStreams.push(asText);
        }
      }
    }
  }

  // Build merged ToUnicode CMap across all CMap streams
  const toUnicode = new Map<string, string>();
  for (const s of decodedStreams) {
    if (s.includes('beginbfchar') || s.includes('beginbfrange')) {
      const partial = parseToUnicodeCMap(s);
      for (const [k, v] of partial.entries()) {
        toUnicode.set(k, v);
      }
    }
  }

  const textChunks: string[] = [];
  for (const s of decodedStreams) {
    if (s.includes('beginbfchar') || s.includes('beginbfrange')) {
      continue;
    }
    // Extract literal strings inside Tj / TJ operators
    for (const litMatch of s.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g)) {
      textChunks.push(decodePdfLiteralString(litMatch[1]));
    }
    // Extract hex strings inside <...> Tj or [...] TJ using ToUnicode map
    for (const hexMatch of s.matchAll(/<([0-9a-fA-F]+)>\s*Tj/g)) {
      const hex = hexMatch[1].toUpperCase();
      let decoded = '';
      if (toUnicode.size > 0) {
        for (let i = 0; i + 4 <= hex.length; i += 4) {
          const glyph4 = hex.slice(i, i + 4);
          decoded += toUnicode.get(glyph4) ?? '';
        }
        if (!decoded) {
          for (let i = 0; i + 2 <= hex.length; i += 2) {
            const glyph2 = hex.slice(i, i + 2);
            decoded += toUnicode.get(glyph2) ?? '';
          }
        }
      }
      if (!decoded) {
        decoded = decodeUtf16BeHex(hex);
      }
      if (decoded) textChunks.push(decoded);
    }
    // Extract TJ arrays
    for (const tjArray of s.matchAll(/\[([\s\S]*?)\]\s*TJ/g)) {
      const inner = tjArray[1];
      let line = '';
      for (const item of inner.matchAll(
        /<([0-9a-fA-F]+)>|\(([^()\\]*(?:\\.[^()\\]*)*)\)/g,
      )) {
        if (item[1]) {
          const hex = item[1].toUpperCase();
          if (toUnicode.size > 0) {
            let mapped = '';
            for (let i = 0; i + 4 <= hex.length; i += 4) {
              mapped += toUnicode.get(hex.slice(i, i + 4)) ?? '';
            }
            if (!mapped) {
              for (let i = 0; i + 2 <= hex.length; i += 2) {
                mapped += toUnicode.get(hex.slice(i, i + 2)) ?? '';
              }
            }
            line += mapped || decodeUtf16BeHex(hex);
          } else {
            line += decodeUtf16BeHex(hex);
          }
        } else if (item[2]) {
          line += decodePdfLiteralString(item[2]);
        }
      }
      if (line) textChunks.push(line);
    }
  }

  return {
    byteLength: buf.length,
    pdfVersion,
    hasHeader,
    hasEof,
    hasFontDescriptor,
    hasEmbeddedFontStream,
    embeddedFontMarkers,
    pageCount,
    fontNames: Array.from(fontNameSet),
    inflatedStreamCount,
    extractedText: textChunks.join('\n'),
    metadataText: metadataPieces.join('\n'),
  };
}

/**
 * High-level assertion helper verifying valid Korean-font PDF structure
 * (anti-tofu check for PROJECT.md A-12 & EC-17).
 */
export function assertValidKoreanPdf(
  buf: Buffer,
  opts: KoreanPdfAssertionOptions = {},
): ParsedPdf {
  const {
    minBytes = 1024,
    requireEmbeddedFont = true,
    expectedTokens = [],
    forbiddenTokens = [],
  } = opts;

  const parsed = parseAndValidatePdf(buf, { minBytes });

  if (parsed.pageCount < 1) {
    throw new Error(`PDF must contain at least 1 page, found ${parsed.pageCount}`);
  }

  if (requireEmbeddedFont) {
    if (!parsed.hasFontDescriptor || !parsed.hasEmbeddedFontStream) {
      throw new Error(
        `PDF failed Korean embedded font check (anti-tofu): hasFontDescriptor=${parsed.hasFontDescriptor}, embeddedFontMarkers=[${parsed.embeddedFontMarkers.join(', ')}], fontNames=[${parsed.fontNames.join(', ')}]`,
      );
    }
  }

  const combinedText = `${parsed.metadataText}\n${parsed.extractedText}`;
  const rawUtf8 = buf.toString('utf8');

  for (const expected of expectedTokens) {
    if (!combinedText.includes(expected) && !rawUtf8.includes(expected)) {
      throw new Error(
        `PDF content missing expected token: "${expected}". Extracted sample: ${combinedText.slice(0, 300)}`,
      );
    }
  }

  for (const forbidden of forbiddenTokens) {
    if (combinedText.includes(forbidden) || rawUtf8.includes(forbidden)) {
      throw new Error(`PDF content leaked forbidden token: "${forbidden}"`);
    }
  }

  return parsed;
}
