import { afterEach, describe, expect, it, vi } from "vitest";
import { api, telegramFailure } from "@/server/notifications/telegram";

const TOKEN = "123456:synthetic-token-for-tests-only-000000";

async function failure(): Promise<unknown> {
  return api(TOKEN, "getUpdates", {}).then(
    () => null,
    (e: unknown) => e,
  );
}

describe("Telegram failures are logged with their reason, without the token", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reports Telegram's error code (401 = revoked token)", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ ok: false, error_code: 401, description: "Unauthorized" }, { status: 401 }));
    expect(telegramFailure(await failure())).toBe(401);
  });

  it("reports only the kind of a network error, never its text", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError(`cannot reach https://api.telegram.org/bot${TOKEN}/getUpdates`);
    });
    expect(telegramFailure(await failure())).toBe("TypeError");
  });
});
