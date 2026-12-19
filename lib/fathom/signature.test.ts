import { createHmac } from "node:crypto";
import { verifyFathomSignature } from "./signature";

const SECRET = `whsec_${Buffer.from("a-test-signing-key-not-a-secret").toString("base64")}`;
const OTHER_SECRET = `whsec_${Buffer.from("a-different-signing-key").toString("base64")}`;
const NOW = 1_780_000_000;
const ID = "msg_1";
const BODY = JSON.stringify({ recording_id: 42, title: "Café 1:1" });

function sign(body = BODY, secret = SECRET, timestamp = NOW, id = ID) {
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

const verify = (overrides: Partial<Parameters<typeof verifyFathomSignature>[0]> = {}) =>
  verifyFathomSignature({
    id: ID,
    timestamp: String(NOW),
    signature: sign(),
    rawBody: Buffer.from(BODY),
    secret: SECRET,
    nowSeconds: NOW,
    ...overrides,
  });

describe("verifyFathomSignature", () => {
  it("accepts a valid signature", () => {
    expect(verify()).toEqual({ ok: true });
  });

  it("rejects a tampered body", () => {
    expect(verify({ rawBody: Buffer.from(BODY.replace("42", "43")) })).toEqual({
      ok: false,
      reason: "signature_mismatch",
    });
  });

  it("rejects a signature made with another secret", () => {
    expect(verify({ signature: sign(BODY, OTHER_SECRET) })).toEqual({
      ok: false,
      reason: "signature_mismatch",
    });
  });

  it("accepts when any one of several signatures matches", () => {
    const signature = `${sign(BODY, OTHER_SECRET)} v1,short ${sign()}`;
    expect(verify({ signature })).toEqual({ ok: true });
  });

  it.each([-301, 301])("rejects a timestamp %i seconds away", (offset) => {
    const timestamp = NOW + offset;
    expect(
      verify({ timestamp: String(timestamp), signature: sign(BODY, SECRET, timestamp) }),
    ).toEqual({ ok: false, reason: "stale_timestamp" });
  });

  it.each([-300, 300])("accepts a timestamp exactly %i seconds away", (offset) => {
    const timestamp = NOW + offset;
    expect(
      verify({ timestamp: String(timestamp), signature: sign(BODY, SECRET, timestamp) }),
    ).toEqual({ ok: true });
  });

  it("rejects a non-numeric timestamp", () => {
    expect(verify({ timestamp: "soon", signature: sign(BODY, SECRET, NaN) })).toEqual({
      ok: false,
      reason: "stale_timestamp",
    });
  });

  it.each(["id", "timestamp", "signature"] as const)("rejects a missing %s header", (header) => {
    expect(verify({ [header]: null })).toEqual({ ok: false, reason: "missing_headers" });
  });

  it("rejects everything when the secret has no key material", () => {
    // An empty HMAC key is valid to Node, so anyone could forge a signature.
    expect(verify({ secret: "whsec_", signature: sign(BODY, "whsec_") })).toEqual({
      ok: false,
      reason: "invalid_secret",
    });
  });
});
