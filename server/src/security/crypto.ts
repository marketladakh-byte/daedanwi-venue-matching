import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const ENVELOPE_VERSION = 'v1';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const HEX_KEY_REGEX = /^[0-9a-fA-F]{64}$/;

export function resolveEncryptionKey(key: string | Buffer): Buffer {
  if (Buffer.isBuffer(key)) {
    if (key.length !== 32) {
      throw new Error(`Invalid encryption key Buffer length: expected 32 bytes, got ${key.length}`);
    }
    return Buffer.from(key);
  }

  if (typeof key !== 'string') {
    throw new Error('Encryption key must be a 64-char hex string, 32-byte UTF-8 string, or 32-byte Buffer');
  }

  if (HEX_KEY_REGEX.test(key)) {
    return Buffer.from(key, 'hex');
  }

  const utf8Buf = Buffer.from(key, 'utf8');
  if (utf8Buf.length === 32) {
    return utf8Buf;
  }

  throw new Error(
    'Invalid encryption key: expected 64-character hex string or 32-byte UTF-8 string',
  );
}

export function encryptField(plaintext: string, key: string | Buffer): string {
  const keyBuf = resolveEncryptionKey(key);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, keyBuf, iv, {
    authTagLength: AUTH_TAG_BYTES,
  });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENVELOPE_VERSION}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptField(envelope: string, key: string | Buffer): string {
  const keyBuf = resolveEncryptionKey(key);
  if (typeof envelope !== 'string') {
    throw new Error('Failed to decrypt field: invalid or tampered payload');
  }

  const parts = envelope.split(':');
  if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) {
    throw new Error('Failed to decrypt field: invalid or tampered payload');
  }

  const [, ivB64, tagB64, ciphertextB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(ciphertextB64, 'base64');

  if (iv.length !== IV_BYTES || tag.length !== AUTH_TAG_BYTES) {
    throw new Error('Failed to decrypt field: invalid or tampered payload');
  }

  try {
    const decipher = crypto.createDecipheriv(ALGORITHM, keyBuf, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    throw new Error('Failed to decrypt field: invalid or tampered payload');
  }
}

export function encryptNullable(
  val: string | null | undefined,
  key: string | Buffer,
): string | null {
  if (val === null || val === undefined) {
    return null;
  }
  return encryptField(val, key);
}

export function decryptNullable(
  val: string | null | undefined,
  key: string | Buffer,
): string | null {
  if (val === null || val === undefined) {
    return null;
  }
  return decryptField(val, key);
}

export class FieldCipher {
  private readonly keyBuf: Buffer;

  constructor(key: string | Buffer) {
    this.keyBuf = resolveEncryptionKey(key);
  }

  encrypt(plaintext: string): string {
    return encryptField(plaintext, this.keyBuf);
  }

  decrypt(envelope: string): string {
    return decryptField(envelope, this.keyBuf);
  }

  encryptNullable(val: string | null | undefined): string | null {
    return encryptNullable(val, this.keyBuf);
  }

  decryptNullable(val: string | null | undefined): string | null {
    return decryptNullable(val, this.keyBuf);
  }
}
