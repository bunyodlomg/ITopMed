import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { PRINT_AGENT_VERSION, PRINT_ERRORS, printErrorKey, withDetail } from "@/lib/print-agent";
import { PRINT_AGENT_ORIGIN } from "@/lib/print-agent-address";

const agent = fs.readFileSync("print-agent/Agent.cs", "utf8");
const messages = JSON.parse(fs.readFileSync("messages/uz-Latn.json", "utf8")) as { printers: { error: Record<string, string> } };

describe("ITop Med Printer (print-agent/Agent.cs) and the website agree", () => {
  it("on the address and the version", () => {
    expect(agent).toContain(`?? "${new URL(PRINT_AGENT_ORIGIN).port}"`);
    expect(agent).toContain(`const int Version = ${PRINT_AGENT_VERSION};`);
    expect(agent).toContain("new TcpListener(IPAddress.Loopback, Port)"); // never reachable from the network
  });

  it("every refusal the program can give while printing has its own explanation", () => {
    const codes = [...agent.matchAll(/"((?:no_|printer_|too_|not_)\w+|layout)"/g)].map((m) => m[1]!);
    expect(codes.length).toBeGreaterThan(6);
    for (const c of codes) expect([c, (PRINT_ERRORS as readonly string[]).includes(c)]).toEqual([c, true]);
    // The technical code is shown after the explanation; an older program sends none.
    expect(withDetail("Text.", "start 1804/1804")).toBe("Text. [start 1804/1804]");
    expect(withDetail("Text.", "")).toBe("Text.");
    expect(withDetail("Text.")).toBe("Text.");
    expect(printErrorKey("something new")).toBe("error.failed");
    for (const c of [...PRINT_ERRORS, "failed"]) expect(messages.printers.error[c]).toBeTruthy();
  });
});
