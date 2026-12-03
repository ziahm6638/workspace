import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { secret } from "./config.ts";

/** A 32-byte key for one purpose, derived from BETTER_AUTH_SECRET. */
export function derive(purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "workspace-app", purpose, 32));
}

export async function sha256(value: string): Promise<string> {
  return createHash("sha256").update(value).digest("base64url");
}

const key = derive("backend credentials");

/** AES-256-GCM. `bind` ties the ciphertext to its row, so it cannot be moved to another user or backend. */
export function seal(plain: string, bind: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(bind));
  return Buffer.concat([iv, cipher.update(plain, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64");
}

export function open(sealed: string, bind: string): string | null {
  try {
    const raw = Buffer.from(sealed, "base64");
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12)).setAAD(Buffer.from(bind));
    decipher.setAuthTag(raw.subarray(-16));
    return decipher.update(raw.subarray(12, -16), undefined, "utf8") + decipher.final("utf8");
  } catch {
    return null; // wrong key or a tampered row; the caller fetches a new credential
  }
}
