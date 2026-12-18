import { randomUUID } from "crypto";

import { redactUrl, redactUrls } from "@/lib/redact-url";

it("cleans URLs in time that grows linearly with long text", () => {
  const texts = [
    "a".repeat(200_000),
    "a.".repeat(100_000),
    `http:${"a".repeat(200_000)}`,
    `https://${"a".repeat(200_000)}`,
    "://".repeat(70_000),
    "/a".repeat(100_000),
  ];

  const start = performance.now();
  for (const text of texts) redactUrls(text);

  // a scan that restarts at every character takes seconds here
  expect(performance.now() - start).toBeLessThan(1000);
});

it("drops the password of a URL inside a URL field's path", () => {
  const secret = randomUUID();

  expect(
    redactUrl(`/proxy/https://someone:${secret}@caldav.example.com/dav/?a=1`)
  ).toBe("/proxy/https://caldav.example.com/dav/");
  expect(
    redactUrl(
      `https://proxy.example.com/https://someone:${secret}@caldav.example.com/dav/`
    )
  ).toBe("https://proxy.example.com/https://caldav.example.com/dav/");
});

it("drops the query and fragment of a link written without its scheme", () => {
  const secret = randomUUID();

  expect(
    redactUrls(`Join at meet.example.com/j/1?pwd=${secret} or /j/2#${secret}`)
  ).toBe("Join at meet.example.com/j/1 or /j/2");
});
