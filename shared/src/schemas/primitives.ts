import { z } from 'zod';
import { isValidDateString } from '../workflow/businessDays.js';

export const dateStrSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '날짜는 YYYY-MM-DD 형식이어야 합니다.')
  .refine(isValidDateString, '유효하지 않은 달력 날짜입니다.');

export const yearMonthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, '년월은 YYYY-MM 형식이어야 합니다.');

export const isoDatetimeSchema = z
  .string()
  .trim()
  .min(10, '유효한 일시(ISO-8601) 형식이어야 합니다.')
  .refine(
    (v) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/.test(v) &&
      !Number.isNaN(Date.parse(v)),
    '유효한 ISO-8601 일시 형식이 아닙니다.',
  );

export const koreaLatSchema = z
  .number()
  .finite('유효한 위도 숫자가 아닙니다.')
  .min(33.0, '대한민국 위도 범위(33.0~38.9)를 벗어났습니다.')
  .max(38.9, '대한민국 위도 범위(33.0~38.9)를 벗어났습니다.');

export const koreaLngSchema = z
  .number()
  .finite('유효한 경도 숫자가 아닙니다.')
  .min(124.5, '대한민국 경도 범위(124.5~132.0)를 벗어났습니다.')
  .max(132.0, '대한민국 경도 범위(124.5~132.0)를 벗어났습니다.');
