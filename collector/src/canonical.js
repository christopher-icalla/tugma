import { createHash } from "node:crypto";

/** JSON with keys sorted at every level and no spaces: one text, and so one hash, per value. */
export function canonicalJson(value) {
  const sort = (v) => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])]));
    return v;
  };
  return JSON.stringify(sort(value));
}

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");
