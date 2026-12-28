/** Byte helpers that run in Node.js and browsers alike (no Buffer). */
export const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export function base64ToBytes(b64) {
  const bin = globalThis.atob(String(b64));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function u32(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n);
  return b;
}

export function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) {
    out.set(p, i);
    i += p.length;
  }
  return out;
}

/** SHA-256 of bytes (Web Crypto), lowercase hex. */
export async function sha256Bytes(bytes) {
  return toHex(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes)));
}
