import crypto from 'node:crypto';

const SCRYPT_PREFIX = 'scrypt';
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;
const SALT_LEN = 16;

const SALT_HEX_LEN = SALT_LEN * 2;
const HASH_HEX_LEN = KEY_LEN * 2;
const HEX_REGEX = /^[0-9a-f]+$/i;

function parseStoredHash(storedHash: string): { saltHex: string; expectedHash: Buffer } | null {
  if (typeof storedHash !== 'string') {
    return null;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== SCRYPT_PREFIX) {
    return null;
  }
  const [, saltHex, hashHex] = parts;
  if (
    saltHex.length !== SALT_HEX_LEN ||
    hashHex.length !== HASH_HEX_LEN ||
    !HEX_REGEX.test(saltHex) ||
    !HEX_REGEX.test(hashHex)
  ) {
    return null;
  }
  return {
    saltHex,
    expectedHash: Buffer.from(hashHex, 'hex'),
  };
}

export function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const saltHex = crypto.randomBytes(SALT_LEN).toString('hex');
    crypto.scrypt(
      password,
      saltHex,
      KEY_LEN,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, derivedKey) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(`${SCRYPT_PREFIX}$${saltHex}$${derivedKey.toString('hex')}`);
      },
    );
  });
}

export function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve) => {
    const parsed = parseStoredHash(storedHash);
    if (!parsed) {
      resolve(false);
      return;
    }

    crypto.scrypt(
      password,
      parsed.saltHex,
      KEY_LEN,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, derivedKey) => {
        if (err || derivedKey.length !== parsed.expectedHash.length) {
          resolve(false);
          return;
        }
        resolve(crypto.timingSafeEqual(derivedKey, parsed.expectedHash));
      },
    );
  });
}

export function hashPasswordSync(password: string): string {
  const saltHex = crypto.randomBytes(SALT_LEN).toString('hex');
  const derivedKey = crypto.scryptSync(password, saltHex, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `${SCRYPT_PREFIX}$${saltHex}$${derivedKey.toString('hex')}`;
}

export function verifyPasswordSync(password: string, storedHash: string): boolean {
  const parsed = parseStoredHash(storedHash);
  if (!parsed) {
    return false;
  }
  try {
    const derivedKey = crypto.scryptSync(password, parsed.saltHex, KEY_LEN, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
    });
    if (derivedKey.length !== parsed.expectedHash.length) {
      return false;
    }
    return crypto.timingSafeEqual(derivedKey, parsed.expectedHash);
  } catch {
    return false;
  }
}
