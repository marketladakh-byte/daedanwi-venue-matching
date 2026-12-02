import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { ApiErrorEnvelope } from '@venue/shared';

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function badRequest(message: string, code = 'BAD_REQUEST', details?: unknown): AppError {
  return new AppError(400, code, message, details);
}

export function unauthorized(message = '인증이 필요합니다.', code = 'UNAUTHORIZED'): AppError {
  return new AppError(401, code, message);
}

export function forbidden(
  message = '해당 리소스에 대한 접근 권한이 없습니다.',
  code = 'FORBIDDEN',
): AppError {
  return new AppError(403, code, message);
}

export function notFound(message = '요청하신 리소스를 찾을 수 없습니다.', code = 'NOT_FOUND'): AppError {
  return new AppError(404, code, message);
}

export function conflict(message: string, code = 'CONFLICT', details?: unknown): AppError {
  return new AppError(409, code, message, details);
}

export function unprocessable(
  message: string,
  code = 'UNPROCESSABLE_ENTITY',
  details?: unknown,
): AppError {
  return new AppError(422, code, message, details);
}

function sendError(
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  details?: unknown,
): void {
  const envelope: ApiErrorEnvelope = {
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  };
  res.status(statusCode).json(envelope);
}

export function notFoundHandler(_req: Request, res: Response): void {
  sendError(res, 404, 'NOT_FOUND', '요청하신 API 경로를 찾을 수 없습니다.');
}

interface SqliteLikeError {
  code?: unknown;
}

interface JsonSyntaxError extends SyntaxError {
  status?: number;
  type?: string;
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (res.headersSent) {
    return;
  }

  if (err instanceof AppError) {
    sendError(res, err.statusCode, err.code, err.message, err.details);
    return;
  }

  if (err instanceof ZodError) {
    const details = err.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
      code: issue.code,
    }));
    sendError(res, 400, 'VALIDATION_ERROR', '입력값이 올바르지 않습니다.', details);
    return;
  }

  if (err instanceof SyntaxError) {
    const syntaxErr = err as JsonSyntaxError;
    if (syntaxErr.status === 400 || syntaxErr.type === 'entity.parse.failed') {
      sendError(res, 400, 'INVALID_JSON', '올바른 JSON 요청 본문이 아닙니다.');
      return;
    }
  }

  const sqliteCode = typeof err === 'object' && err !== null ? (err as SqliteLikeError).code : undefined;
  if (typeof sqliteCode === 'string') {
    if (
      sqliteCode === 'SQLITE_CONSTRAINT_UNIQUE' ||
      sqliteCode === 'SQLITE_CONSTRAINT_PRIMARYKEY'
    ) {
      sendError(res, 409, 'CONFLICT', '이미 존재하는 리소스 또는 중복된 요청입니다.');
      return;
    }
    if (sqliteCode === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
      sendError(res, 409, 'FOREIGN_KEY_CONFLICT', '참조 무결성 제약 조건에 위배되었습니다.');
      return;
    }
    if (sqliteCode === 'SQLITE_CONSTRAINT_CHECK' || sqliteCode === 'SQLITE_CONSTRAINT_NOTNULL') {
      sendError(res, 400, 'CONSTRAINT_VIOLATION', '데이터 제약 조건에 위배되는 요청입니다.');
      return;
    }
  }

  sendError(
    res,
    500,
    'INTERNAL_SERVER_ERROR',
    '서버 내부 오류가 발생했습니다. 잠시 후 다시 시도해주세요.',
  );
}
