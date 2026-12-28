/**
 * Reads the attestation contract's events from their XDR. The same rules as the
 * collector's decode.js (collector/src/decode.js), with the Stellar SDK passed
 * in so this runs in browsers too.
 */
import { toHex } from "./bytes.js";

const text = (v) => {
  if (typeof v !== "string") throw new Error("expected text");
  return v;
};
const address = (v) => {
  if (typeof v !== "string" || !/^[GC][A-Z2-7]{55}$/.test(v)) throw new Error("expected an address");
  return v;
};
const version = (v) => {
  if (!Number.isInteger(v) || v < 1) throw new Error("expected a version number");
  return v;
};
const flag = (v) => {
  if (typeof v !== "boolean") throw new Error("expected true or false");
  return v;
};
const hash = (v) => {
  if (!(v instanceof Uint8Array) || v.length !== 32) throw new Error("expected 32 bytes");
  return toHex(v);
};

export const EVENTS = Object.freeze({
  attested: { topics: ["org", "package_id"], data: { version, hash, attester: address } },
  countersigned: { topics: ["org", "package_id"], data: { version, verifier: address } },
  signer_changed: { topics: ["org"], data: { signer: address, authorized: flag } },
});

/**
 * @returns {{ type: string | null, topics: object | null, data: object | null, error: string | null }}
 */
export function decodeEvent(sdk, topicsXdr, valueXdr) {
  const fromXdr = (b64) => sdk.scValToNative(sdk.xdr.ScVal.fromXDR(b64, "base64"));
  let type = null;
  try {
    const [name, ...rest] = topicsXdr.map(fromXdr);
    type = typeof name === "string" ? name : null;
    const spec = Object.hasOwn(EVENTS, type ?? "") ? EVENTS[type] : null;
    if (!spec) throw new Error(`unknown event name ${JSON.stringify(type)}`);
    if (rest.length !== spec.topics.length) throw new Error(`expected ${spec.topics.length + 1} topics, found ${rest.length + 1}`);
    const value = fromXdr(valueXdr);
    if (!value || typeof value !== "object") throw new Error("the data is not a map");
    const fields = Object.keys(spec.data);
    const extra = Object.keys(value).filter((k) => !fields.includes(k));
    if (extra.length) throw new Error(`unexpected data field ${extra[0]}`);
    const read = (key, as, v) => {
      try {
        return [key, as(v)];
      } catch (e) {
        throw new Error(`${key}: ${e.message}`);
      }
    };
    return {
      type,
      topics: Object.fromEntries(spec.topics.map((key, i) => read(key, text, rest[i]))),
      data: Object.fromEntries(fields.map((key) => read(key, spec.data[key], value[key]))),
      error: null,
    };
  } catch (e) {
    return { type, topics: null, data: null, error: e.message };
  }
}
