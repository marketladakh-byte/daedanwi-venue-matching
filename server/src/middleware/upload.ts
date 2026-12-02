import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { AppError, badRequest, unprocessable } from './errorHandler.js';

export const MAX_UPLOAD_SIZE_BYTES = 20 * 1024 * 1024; // 20 MB

const ALLOWED_DOC_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/haansofthwp',
  'application/x-hwp',
]);

const ALLOWED_DOC_EXTS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.docx',
  '.doc',
  '.xlsx',
  '.hwp',
]);

const BLOCKED_EXTS = new Set([
  '.exe',
  '.dll',
  '.sh',
  '.bat',
  '.cmd',
  '.msi',
  '.js',
  '.mjs',
  '.cjs',
  '.html',
  '.htm',
  '.svg',
  '.php',
  '.py',
]);

export interface StoredUploadedFile {
  originalFilename: string;
  storedFilename: string;
  relativePath: string;
  absolutePath: string;
  mimeType: string;
  fileSizeBytes: number;
  checksumSha256: string;
}

function hasPdfMagic(buf: Buffer): boolean {
  return buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === '%PDF';
}

function hasPngMagic(buf: Buffer): boolean {
  return (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  );
}

function hasJpegMagic(buf: Buffer): boolean {
  return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

function hasZipMagic(buf: Buffer): boolean {
  return (
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07) &&
    (buf[3] === 0x04 || buf[3] === 0x06 || buf[3] === 0x08)
  );
}

function hasExeMagic(buf: Buffer): boolean {
  return buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a; // MZ
}

export function validateUploadedFile(
  file: Express.Multer.File,
  opts: { pdfOnly?: boolean } = {},
): void {
  if (!file.buffer || file.buffer.length === 0 || file.size === 0) {
    throw badRequest('빈 파일(0바이트)은 업로드할 수 없습니다.', 'EMPTY_FILE');
  }

  if (file.buffer.length > MAX_UPLOAD_SIZE_BYTES) {
    throw new AppError(413, 'FILE_TOO_LARGE', '파일 크기는 최대 20MB를 초과할 수 없습니다.');
  }

  const ext = path.extname(file.originalname || '').toLowerCase();
  const mime = (file.mimetype || '').toLowerCase();

  if (BLOCKED_EXTS.has(ext) || hasExeMagic(file.buffer)) {
    throw unprocessable('허용되지 않는 실행 파일 또는 위험한 파일 형식입니다.', 'INVALID_FILE_TYPE');
  }

  if (opts.pdfOnly) {
    if (ext !== '.pdf' || mime !== 'application/pdf' || !hasPdfMagic(file.buffer)) {
      throw unprocessable('PDF 파일만 업로드할 수 있습니다.', 'INVALID_FILE_TYPE');
    }
    return;
  }

  if (!ALLOWED_DOC_EXTS.has(ext) || !ALLOWED_DOC_MIMES.has(mime)) {
    throw unprocessable(
      '허용되지 않는 파일 형식입니다. (PDF, DOCX, XLSX, HWP, PNG, JPG만 허용)',
      'INVALID_FILE_TYPE',
    );
  }

  // Magic-byte sanity checks for common binary types
  if (ext === '.pdf' && !hasPdfMagic(file.buffer)) {
    throw unprocessable('올바른 PDF 파일 형식이 아닙니다.', 'INVALID_FILE_TYPE');
  }
  if (ext === '.png' && !hasPngMagic(file.buffer)) {
    throw unprocessable('올바른 PNG 이미지 형식이 아닙니다.', 'INVALID_FILE_TYPE');
  }
  if ((ext === '.jpg' || ext === '.jpeg') && !hasJpegMagic(file.buffer)) {
    throw unprocessable('올바른 JPEG 이미지 형식이 아닙니다.', 'INVALID_FILE_TYPE');
  }
  if ((ext === '.docx' || ext === '.xlsx') && !hasZipMagic(file.buffer)) {
    throw unprocessable('올바른 Office 문서(OOXML) 형식이 아닙니다.', 'INVALID_FILE_TYPE');
  }
}

export function persistUploadedFile(
  file: Express.Multer.File,
  uploadDir: string,
  subDir: string,
  opts: { pdfOnly?: boolean } = {},
): StoredUploadedFile {
  validateUploadedFile(file, opts);

  const safeExt = path.extname(file.originalname || '').toLowerCase().replace(/[^a-z0-9.]/g, '') || '.bin';
  const storedFilename = `${Date.now()}_${crypto.randomBytes(12).toString('hex')}${safeExt}`;
  const targetDir = path.resolve(uploadDir, subDir);
  fs.mkdirSync(targetDir, { recursive: true });

  const absolutePath = path.join(targetDir, storedFilename);
  fs.writeFileSync(absolutePath, file.buffer);

  const checksumSha256 = crypto.createHash('sha256').update(file.buffer).digest('hex');

  // Decode potential latin1-encoded UTF-8 Korean filenames from multipart headers
  let originalFilename = file.originalname || storedFilename;
  try {
    const decoded = Buffer.from(originalFilename, 'latin1').toString('utf8');
    if (/[가-힣]/.test(decoded) && !/[가-힣]/.test(originalFilename)) {
      originalFilename = decoded;
    }
  } catch {
    // Keep original
  }

  return {
    originalFilename,
    storedFilename,
    relativePath: path.join(subDir, storedFilename),
    absolutePath,
    mimeType: file.mimetype,
    fileSizeBytes: file.buffer.length,
    checksumSha256,
  };
}

const memoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_SIZE_BYTES,
    files: 10,
  },
});

function wrapMulter(handler: RequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    handler(req, res, (err: unknown) => {
      if (!err) {
        next();
        return;
      }
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          next(new AppError(413, 'FILE_TOO_LARGE', '파일 크기는 최대 20MB를 초과할 수 없습니다.'));
          return;
        }
        next(badRequest(`파일 업로드 오류: ${err.message}`, 'UPLOAD_ERROR'));
        return;
      }
      next(err);
    });
  };
}

export function uploadSingleFile(fieldName = 'file'): RequestHandler {
  return wrapMulter(memoryUpload.single(fieldName));
}

export function uploadAnyFiles(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const contentType = req.headers['content-type'] ?? '';
    if (!contentType.toLowerCase().includes('multipart/form-data')) {
      next();
      return;
    }
    wrapMulter(memoryUpload.any())(req, res, next);
  };
}
