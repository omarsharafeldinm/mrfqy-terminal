import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../mrfqy/identity.js", () => ({
  MRFQY_PROVIDER: "mrfqy",
  mrfqySubForUser: async (userId: string | null | undefined) => (userId ? `sub-${userId}` : null),
}));

const settings = {
  enabled: true,
  allowedPorts: [22, 2222],
  blockedCidrs: ["203.0.113.0/24"],
  maxNewConnectionsPerHour: 2,
};

beforeAll(() => {
  process.env.MRFQY_OIDC_CLIENT_ID = "mrfqy_terminal";
  process.env.MRFQY_OIDC_CLIENT_SECRET = "test-secret";
  process.env.MRFQY_API_URL = "http://mrfqy.test";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (String(url).endsWith("/config")) {
        return new Response(JSON.stringify({ settings, blockedSubs: ["sub-blocked"] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    }),
  );
});

afterAll(() => {
  delete process.env.MRFQY_OIDC_CLIENT_ID;
  delete process.env.MRFQY_OIDC_CLIENT_SECRET;
  delete process.env.MRFQY_API_URL;
  vi.unstubAllGlobals();
});

describe("Mrfqy Terminal connection guard", async () => {
  const { assertEgressAllowed, checkSavedHost } = await import("../../mrfqy/egress.js");

  it("allows a public address on an allowed port", async () => {
    await expect(assertEgressAllowed({ host: "8.8.8.8", port: 22, countConnection: false })).resolves.toBe("8.8.8.8");
    await expect(assertEgressAllowed({ host: "1.1.1.1", port: 2222, countConnection: false })).resolves.toBe("1.1.1.1");
  });

  it.each(["10.0.0.5", "127.0.0.1", "192.168.1.10", "172.17.0.1", "169.254.169.254", "::1", "::ffff:10.0.0.1", "100.64.0.1"])(
    "refuses the internal address %s",
    async (host) => {
      await expect(assertEgressAllowed({ host, port: 22, countConnection: false })).rejects.toMatchObject({
        code: "address_not_allowed",
      });
    },
  );

  it("refuses ranges HQ blocked", async () => {
    await expect(assertEgressAllowed({ host: "203.0.113.9", port: 22, countConnection: false })).rejects.toMatchObject({
      code: "address_not_allowed",
    });
  });

  it("refuses ports HQ didn't allow", async () => {
    await expect(assertEgressAllowed({ host: "8.8.8.8", port: 5432, countConnection: false })).rejects.toMatchObject({
      code: "port_not_allowed",
    });
  });

  it("refuses blocked Mrfqy accounts", async () => {
    await expect(assertEgressAllowed({ host: "8.8.8.8", port: 22, userId: "blocked" })).rejects.toMatchObject({
      code: "blocked",
    });
  });

  it("caps new connections per hour", async () => {
    await assertEgressAllowed({ host: "8.8.8.8", port: 22, userId: "u1" });
    await assertEgressAllowed({ host: "8.8.8.8", port: 22, userId: "u1" });
    await expect(assertEgressAllowed({ host: "8.8.8.8", port: 22, userId: "u1" })).rejects.toMatchObject({
      code: "rate_limited",
    });
  });

  it("checks saved hosts without DNS", async () => {
    await expect(checkSavedHost("server.example.com", 22)).resolves.toBeUndefined();
    await expect(checkSavedHost("localhost", 22)).rejects.toMatchObject({ code: "address_not_allowed" });
    await expect(checkSavedHost("10.1.2.3", 22)).rejects.toMatchObject({ code: "address_not_allowed" });
    await expect(checkSavedHost("8.8.8.8", 3389)).rejects.toMatchObject({ code: "port_not_allowed" });
  });
});
