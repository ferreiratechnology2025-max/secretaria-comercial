import crypto from "node:crypto";

interface HashedSecret {
  salt: string;
  hash: string;
}

function hashSecret(value: string): HashedSecret {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(value, salt, 32);
  return {
    salt: salt.toString("base64url"),
    hash: derived.toString("base64url"),
  };
}

function verifySecret(value: string, saltText: string, expectedHash: string): boolean {
  try {
    const salt = Buffer.from(saltText, "base64url");
    const expected = Buffer.from(expectedHash, "base64url");
    const actual = crypto.scryptSync(value, salt, expected.length);
    return expected.length > 0 && expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function hashPassword(password: string): { salt: string; passwordHash: string } {
  const hashed = hashSecret(password);
  return {
    salt: hashed.salt,
    passwordHash: hashed.hash,
  };
}

export function verifyPassword(password: string, saltText: string, expectedHash: string): boolean {
  return verifySecret(password, saltText, expectedHash);
}

export function createToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function createRecoveryKey(): string {
  return `SC-${createToken(32)}`;
}

export function hashRecoverySecret(value: string): { salt: string; secretHash: string } {
  const hashed = hashSecret(value);
  return { salt: hashed.salt, secretHash: hashed.hash };
}

export function verifyRecoverySecret(value: string, saltText: string, expectedHash: string): boolean {
  return verifySecret(value, saltText, expectedHash);
}

export function createRecoveryCode(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
}
