import { randomBytes } from "node:crypto";
import { sameState, seal, unseal } from "./session";

describe("GitHub sign-in cookies", () => {
  const key = randomBytes(32);
  afterEach(() => vi.useRealTimers());

  it("opens only for the user it was sealed for, with the same key", () => {
    const sealed = seal("ghu_secret", "user-1", key, 60);
    expect(sealed).not.toContain("ghu_secret");
    expect(unseal(sealed, "user-1", key)).toBe("ghu_secret");
    expect(unseal(sealed, "user-2", key)).toBeNull();
    expect(unseal(sealed, "user-1", randomBytes(32))).toBeNull();
  });

  it("expires, whatever the browser does with the cookie", () => {
    vi.useFakeTimers();
    const sealed = seal("x", "user-1", key, 60);
    vi.advanceTimersByTime(61_000);
    expect(unseal(sealed, "user-1", key)).toBeNull();
  });

  it.each([undefined, "", "junk", "v1:a:b:c"])("rejects %j", (value) => {
    expect(unseal(value, "user-1", key)).toBeNull();
  });

  it("never matches a missing state", () => {
    expect(sameState(null, null)).toBe(false);
    expect(sameState("", "")).toBe(false);
    expect(sameState("abc", "abd")).toBe(false);
    expect(sameState("abc", "abcd")).toBe(false);
    expect(sameState("abc", "abc")).toBe(true);
  });
});
