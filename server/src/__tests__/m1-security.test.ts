import { describe, expect, it } from 'vitest';
import {
  FieldCipher,
  decryptField,
  decryptNullable,
  encryptField,
  encryptNullable,
  resolveEncryptionKey,
} from '../security/crypto.js';
import {
  hashPassword,
  hashPasswordSync,
  verifyPassword,
  verifyPasswordSync,
} from '../security/password.js';

describe('server security — scrypt passwords & AES-256-GCM field encryption', () => {
  describe('scrypt password hashing', () => {
    it('hashes and verifies passwords asynchronously with unique random salts', async () => {
      const h1 = await hashPassword('Demo1234!');
      const h2 = await hashPassword('Demo1234!');

      expect(h1).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
      expect(h2).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
      expect(h1).not.toBe(h2);

      expect(await verifyPassword('Demo1234!', h1)).toBe(true);
      expect(await verifyPassword('Demo1234!', h2)).toBe(true);
      expect(await verifyPassword('WrongPass1!', h1)).toBe(false);
    });

    it('hashes and verifies passwords synchronously and handles malformed hashes safely', () => {
      const h = hashPasswordSync('SyncPass99!');
      expect(h).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
      expect(verifyPasswordSync('SyncPass99!', h)).toBe(true);
      expect(verifyPasswordSync('Wrong!', h)).toBe(false);

      // Malformed inputs must return false without throwing
      expect(verifyPasswordSync('any', 'not-a-valid-hash')).toBe(false);
      expect(verifyPasswordSync('any', 'scrypt$short$short')).toBe(false);
      expect(verifyPasswordSync('any', 'bcrypt$aaa$bbb')).toBe(false);
    });
  });

  describe('AES-256-GCM field encryption', () => {
    const keyHex = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const otherKeyHex = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

    it('round-trips ASCII, Hangul, and empty strings with unique random IVs per call', () => {
      const samples = ['010-2100-1001', '청주예술의전당 대공연장 123-45-67890', ''];
      for (const plaintext of samples) {
        const enc1 = encryptField(plaintext, keyHex);
        const enc2 = encryptField(plaintext, keyHex);

        expect(enc1.startsWith('v1:')).toBe(true);
        expect(enc1.split(':')).toHaveLength(4);
        expect(enc1).not.toBe(enc2);

        expect(decryptField(enc1, keyHex)).toBe(plaintext);
        expect(decryptField(enc2, keyHex)).toBe(plaintext);
      }
    });

    it('detects tampering in IV, auth tag, ciphertext, version, and wrong key', () => {
      const enc = encryptField('sensitive-phone-010-9999-8888', keyHex);
      const [ver, ivB64, tagB64, ctB64] = enc.split(':');

      const flipByte = (b64: string): string => {
        const buf = Buffer.from(b64, 'base64');
        buf[0] ^= 0xff;
        return buf.toString('base64');
      };

      expect(() => decryptField(`${ver}:${flipByte(ivB64)}:${tagB64}:${ctB64}`, keyHex)).toThrow();
      expect(() => decryptField(`${ver}:${ivB64}:${flipByte(tagB64)}:${ctB64}`, keyHex)).toThrow();
      expect(() => decryptField(`${ver}:${ivB64}:${tagB64}:${flipByte(ctB64)}`, keyHex)).toThrow();
      expect(() => decryptField(`v2:${ivB64}:${tagB64}:${ctB64}`, keyHex)).toThrow();
      expect(() => decryptField(enc, otherKeyHex)).toThrow();
      expect(() => decryptField('plain-unencrypted-string', keyHex)).toThrow();
    });

    it('validates key formats and supports nullable helpers & FieldCipher class', () => {
      expect(resolveEncryptionKey(keyHex)).toHaveLength(32);
      expect(resolveEncryptionKey('12345678901234567890123456789012')).toHaveLength(32);
      expect(() => resolveEncryptionKey('too-short')).toThrow();
      expect(() => resolveEncryptionKey(Buffer.alloc(16))).toThrow();

      expect(encryptNullable(null, keyHex)).toBeNull();
      expect(encryptNullable(undefined, keyHex)).toBeNull();
      expect(decryptNullable(null, keyHex)).toBeNull();

      const cipher = new FieldCipher(keyHex);
      const enc = cipher.encryptNullable('301-82-30001');
      expect(enc).not.toBeNull();
      expect(cipher.decryptNullable(enc)).toBe('301-82-30001');
    });
  });
});
