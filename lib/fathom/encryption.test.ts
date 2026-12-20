import { randomBytes } from "node:crypto";
import { decryptText, encryptText, parseEncryptionKey } from "./encryption";

const key = randomBytes(32);

describe("Fathom content encryption", () => {
  it("round-trips text, including non-ASCII", () => {
    const text = "Café ☕ — transcript";
    expect(decryptText(encryptText(text, key), key)).toBe(text);
  });

  it("does not leave the plaintext readable", () => {
    expect(encryptText("confidential", key)).not.toContain("confidential");
  });

  it("produces different output each time, so equal summaries are not linkable", () => {
    expect(encryptText("same", key)).not.toBe(encryptText("same", key));
  });

  it("refuses to decrypt with another key", () => {
    expect(() => decryptText(encryptText("x", key), randomBytes(32))).toThrow();
  });

  it("refuses altered ciphertext", () => {
    const [version, iv, tag, body] = encryptText("hello there", key).split(":");
    const altered = Buffer.from(body, "base64");
    altered[0] ^= 1;
    expect(() =>
      decryptText([version, iv, tag, altered.toString("base64")].join(":"), key),
    ).toThrow();
  });

  it("accepts a 32-byte base64 key and rejects any other length", () => {
    expect(parseEncryptionKey(key.toString("base64"))).toEqual(key);
    expect(() => parseEncryptionKey(randomBytes(16).toString("base64"))).toThrow(
      "FATHOM_ENCRYPTION_KEY must be 32 bytes, base64 encoded",
    );
  });
});
