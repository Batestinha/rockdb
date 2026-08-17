import { describe, expect, it } from "vitest";
import {
  OperatorConsoleOriginSchema,
  OperatorConsoleSessionV1Schema,
  WABP_CONSOLE_CANONICAL_ORIGIN,
} from "../src/operator-console.js";

const ownerUserId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";

describe("operator-console contracts", () => {
  it("accepts only an exact affirmative owner-session projection", () => {
    const session = {
      schemaVersion: 1,
      applicationKey: "operator-console",
      origin: WABP_CONSOLE_CANONICAL_ORIGIN,
      topomareUserId: ownerUserId,
      accountStatus: "ACTIVE",
      permissions: { launch: true, full: true },
    } as const;

    expect(OperatorConsoleSessionV1Schema.parse(session)).toEqual(session);
    for (const invalid of [
      { ...session, schemaVersion: 2 },
      { ...session, applicationKey: "hub" },
      { ...session, topomareUserId: "owner" },
      { ...session, accountStatus: "SUSPENDED" },
      { ...session, permissions: { launch: false, full: true } },
      { ...session, permissions: { launch: true, full: false } },
      { ...session, whatsappJid: "351000000000@s.whatsapp.net" },
      { ...session, token: "must-not-cross-the-contract" },
    ]) {
      expect(OperatorConsoleSessionV1Schema.safeParse(invalid).success).toBe(false);
    }
  });

  it("requires exact canonical HTTPS origins", () => {
    expect(OperatorConsoleOriginSchema.parse(WABP_CONSOLE_CANONICAL_ORIGIN)).toBe(
      WABP_CONSOLE_CANONICAL_ORIGIN,
    );
    expect(
      OperatorConsoleOriginSchema.parse("https://wa-bot-operator-console.example.ts.net"),
    ).toBe("https://wa-bot-operator-console.example.ts.net");

    for (const origin of [
      "http://wabpconsole.topomare.de",
      "https://wabpconsole.topomare.de/",
      "https://wabpconsole.topomare.de/console",
      "https://user@wabpconsole.topomare.de",
      "https://wabpconsole.topomare.de?token=legacy",
      "https://wabpconsole.topomare.de:444",
    ]) {
      expect(OperatorConsoleOriginSchema.safeParse(origin).success).toBe(false);
    }
  });
});
