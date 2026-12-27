import { describe, expect, it } from "vite-plus/test";

import { emailProblems } from "../../scripts/email-rules.ts";
import { PLACEHOLDERS } from "../../scripts/placeholders.ts";

const [DOMAIN = ""] = PLACEHOLDERS;

describe("the addresses of the app", () => {
  const FROM = "hello@mail.harbor.example";
  const email = { from: FROM, replyTo: null };

  it.each([
    ["no sender for an app that sends mail", { email: null, support: null }, "EMAIL"],
    [
      "a sender with the placeholder",
      { email: { ...email, from: `a@${DOMAIN}` }, support: null },
      "EMAIL.from",
    ],
    [
      "a name before the sender",
      { email: { ...email, from: `Harbor <${FROM}>` }, support: null },
      "EMAIL.from",
    ],
    [
      "a reply address that is none",
      { email: { ...email, replyTo: "help" }, support: null },
      "EMAIL.replyTo",
    ],
    [
      "a support address with the placeholder",
      { email, support: `help@${DOMAIN}` },
      "SUPPORT_EMAIL",
    ],
  ])("fail with %s", (_name, addresses, setting) => {
    const problems = emailProblems(addresses, ["report_ready"]);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(setting);
  });

  it("pass with only a sender, and with none when nothing sends mail", () => {
    expect(emailProblems({ email, support: null }, ["report_ready"])).toEqual([]);
    expect(emailProblems({ email: null, support: null }, [])).toEqual([]);
  });
});
