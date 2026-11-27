import { randomBytes, scrypt, timingSafeEqual } from "crypto";

const KEY_LENGTH = 64;
const SCRYPT_COST = 16_384;
const SALT_LENGTH = 16;
const DUMMY_HASH = `scrypt$${SCRYPT_COST}$${Buffer.alloc(SALT_LENGTH).toString("base64url")}$${Buffer.alloc(KEY_LENGTH).toString("base64url")}`;

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LENGTH, { N: SCRYPT_COST, r: 8, p: 1 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  if ([...password].length < 12 || Buffer.byteLength(password, "utf8") > 128) {
    throw new Error("Passwords must be between 12 and 128 characters");
  }
  const salt = randomBytes(SALT_LENGTH);
  const key = await deriveKey(password, salt);
  return `scrypt$${SCRYPT_COST}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function verifyPassword(password: string, encodedHash: string): Promise<boolean> {
  const parts = encodedHash.split("$");
  if (
    parts.length !== 4 ||
    parts[0] !== "scrypt" ||
    parts[1] !== String(SCRYPT_COST)
  ) {
    await deriveKey(password, Buffer.alloc(SALT_LENGTH));
    return false;
  }

  const salt = Buffer.from(parts[2], "base64url");
  const expectedKey = Buffer.from(parts[3], "base64url");
  if (salt.length !== SALT_LENGTH || expectedKey.length !== KEY_LENGTH) {
    await deriveKey(password, Buffer.alloc(SALT_LENGTH));
    return false;
  }

  const actualKey = await deriveKey(password, salt);
  return timingSafeEqual(actualKey, expectedKey);
}

export async function verifyUnknownUserPassword(password: string): Promise<void> {
  await verifyPassword(password, DUMMY_HASH);
}
