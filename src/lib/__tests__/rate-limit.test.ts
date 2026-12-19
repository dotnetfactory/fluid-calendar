import { allowRequest, clientAddress } from "@/lib/rate-limit";

const HOUR = 60 * 60 * 1000;

describe("allowRequest", () => {
  it("forgets the oldest key once 10,000 keys are counted, so memory stays bounded", () => {
    expect(allowRequest("oldest", 1, HOUR)).toBe(true);
    expect(allowRequest("oldest", 1, HOUR)).toBe(false);
    for (let i = 0; i < 10_000; i++) allowRequest(`key-${i}`, 1, HOUR);
    // Its count is gone, so it starts a new window
    expect(allowRequest("oldest", 1, HOUR)).toBe(true);
    // The newest keys are still counted
    expect(allowRequest("key-9999", 1, HOUR)).toBe(false);
  });
});

describe("clientAddress", () => {
  const request = (headers: Record<string, string>) =>
    new Request("http://localhost/", { headers });

  it("reads the address a reverse proxy sets", () => {
    expect(
      clientAddress(
        request({
          "x-real-ip": "203.0.113.7",
          "x-forwarded-for": "198.51.100.1",
        })
      )
    ).toBe("203.0.113.7");
  });

  it("falls back to the first forwarded address, then to one shared key", () => {
    expect(
      clientAddress(request({ "x-forwarded-for": "198.51.100.1, 10.0.0.1" }))
    ).toBe("198.51.100.1");
    expect(clientAddress(request({}))).toBe("unknown");
  });

  it("cuts a header longer than any address, so keys stay small", () => {
    expect(clientAddress(request({ "x-real-ip": "1".repeat(100) }))).toBe(
      "1".repeat(64)
    );
  });
});
