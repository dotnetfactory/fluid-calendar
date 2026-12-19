import { getPasswordResetTemplate } from "@/lib/email/templates/password-reset";

describe("password reset email", () => {
  it("shows the account's name as text", () => {
    const html = getPasswordResetTemplate(
      `<i title="name">name & 'x'</i>`,
      "https://example.com/reset-password?token=token",
      new Date("2026-06-01T15:00:00Z")
    );

    expect(html).toContain(
      "Hi &lt;i title=&quot;name&quot;&gt;name &amp; &#39;x&#39;&lt;/i&gt;,"
    );
    expect(html).not.toContain('<i title="');
  });
});
