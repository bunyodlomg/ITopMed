import { describe, expect, it } from "vitest";
import { SERVER_ONLY_MESSAGES } from "@/i18n/client-messages";
import { serverOnlyMessagePaths } from "../scripts/lib/client-messages";

describe("messages sent to the browser", () => {
  it("leaves out only texts no browser code uses (run `npm run i18n:client` after changing client code)", () => {
    const now = new Set(serverOnlyMessagePaths());
    // A path in the list that client code now uses would show its raw key on screen: never allowed.
    expect(SERVER_ONLY_MESSAGES.filter((p) => !now.has(p))).toEqual([]);
  });
});
