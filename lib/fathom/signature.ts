import { createHmac, timingSafeEqual } from "node:crypto";

const TOLERANCE_SECONDS = 300;
const SECRET_PREFIX = "whsec_";

export type SignatureResult =
  | { ok: true }
  | {
      ok: false;
      reason: "missing_headers" | "invalid_secret" | "stale_timestamp" | "signature_mismatch";
    };

type SignatureInput = {
  id: string | null;
  timestamp: string | null;
  signature: string | null;
  /** The exact bytes received. Re-serialised JSON will not verify. */
  rawBody: Buffer;
  secret: string;
  nowSeconds?: number;
};

/** Standard Webhooks verification. This is the webhook route's only authentication. */
export function verifyFathomSignature({
  id,
  timestamp,
  signature,
  rawBody,
  secret,
  nowSeconds = Math.floor(Date.now() / 1000),
}: SignatureInput): SignatureResult {
  if (!id || !timestamp || !signature) return { ok: false, reason: "missing_headers" };

  const key = Buffer.from(
    secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : "",
    "base64",
  );
  if (key.length === 0) return { ok: false, reason: "invalid_secret" };

  if (!/^\d+$/.test(timestamp) || Math.abs(nowSeconds - Number(timestamp)) > TOLERANCE_SECONDS) {
    return { ok: false, reason: "stale_timestamp" };
  }

  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.`).update(rawBody).digest();

  const matches = signature.split(" ").some((entry) => {
    if (!entry.startsWith("v1,")) return false;
    const candidate = Buffer.from(entry.slice("v1,".length), "base64");
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  });

  return matches ? { ok: true } : { ok: false, reason: "signature_mismatch" };
}
