import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { REQUEST_ID_HEADER, RETRY_HEADER, pickHeaders } from "@/lib/offline/codec";
import { sendPatiently } from "@/lib/offline/outbox";
import { settledServerState } from "@/lib/offline/reachable";
import { recordAudit } from "@/server/audit";
import { alreadyDone, backTo } from "@/server/auth/already-done";
import { disconnectAll, withAppContext } from "@/server/db";
import { submissionId } from "@/server/http";
import { registerPatient } from "@/server/patients/patients";
import { addStaffMember } from "@/server/clinic/admin";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

/** A dropped connection, a restarting server or an update must not cost a clinic its entry - nor write it twice. */

const gone = () => Promise.reject(new TypeError("Failed to fetch"));
const init: RequestInit = { method: "POST", headers: { "next-action": "a1", [REQUEST_ID_HEADER]: "id-1" }, body: "x" };

describe("sending a form", () => {
  it("one dropped connection is not noticed; the second try carries the same id", async () => {
    const sent: RequestInit[] = [];
    const res = await sendPatiently((i) => (sent.push(i), sent.length === 1 ? gone() : Promise.resolve(new Response("ok"))), init, [1, 1]);
    expect(await res.text()).toBe("ok");
    expect(sent).toHaveLength(2);
    const [first, second] = sent.map((i) => new Headers(i.headers));
    expect(first!.get(RETRY_HEADER)).toBeNull();
    expect(second!.get(RETRY_HEADER)).toBeTruthy();
    expect(second!.get(REQUEST_ID_HEADER)).toBe("id-1");
    expect(sent[1]!.body).toBe("x");
  });

  it("a restarting server (502-504) is waited for", async () => {
    const answers = [502, 503, 200];
    const res = await sendPatiently(async () => new Response("", { status: answers.shift()! }), init, [1, 1]);
    expect(res.status).toBe(200);
  });

  it("gives up like fetch does, so the form is kept on the device", async () => {
    const send = vi.fn(gone);
    await expect(sendPatiently(send, init, [1, 1])).rejects.toBeInstanceOf(TypeError);
    expect(send).toHaveBeenCalledTimes(3);
    await expect(sendPatiently(async () => new Response("", { status: 502 }), init, [1])).rejects.toBeInstanceOf(TypeError);
  });

  it("an answer of the app itself, also an error, is never repeated", async () => {
    const send = vi.fn(async () => new Response("", { status: 500 }));
    expect((await sendPatiently(send, init, [1, 1])).status).toBe(500);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("the id is kept with a form saved on the device", () => {
    expect(pickHeaders(init.headers)).toMatchObject({ [REQUEST_ID_HEADER]: "id-1" });
  });
});

describe("no connection is said only when it is true", () => {
  it("missed answers are asked again first; a server that answers 503 is busy, not away", async () => {
    vi.useFakeTimers();
    try {
      const say = async (...answers: (number | null)[]) => {
        vi.stubGlobal("fetch", async () => {
          const a = answers.length > 1 ? answers.shift()! : answers[0]!;
          if (a === null) throw new TypeError("Failed to fetch");
          return new Response("", { status: a });
        });
        const p = settledServerState();
        await vi.runAllTimersAsync();
        return p;
      };
      expect(await say(null, null, 200)).toBe("up");
      expect(await say(503)).toBe("busy");
      expect(await say(null)).toBe("down");
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe("a form sent twice is done once", () => {
  let tenantId: string;
  let userId: string;
  let desk: Awaited<ReturnType<typeof clinicContext>>;
  const other = randomUUID();

  beforeAll(async () => {
    const owner = await clinicWithOwner(await platformActor());
    const login = uniq("desk");
    await addStaffMember(owner.ctx, { fullName: "Synthetic Desk", username: login, password: PASSWORD, roleKeys: ["receptionist"] }, META);
    desk = await clinicContext(login, owner.slug);
    tenantId = desk.tenant.id;
    userId = desk.principal.user.id;
  });
  afterAll(disconnectAll);

  const write = (requestId: string, action: string) =>
    withAppContext({ tenantId, userId }, (tx) => recordAudit(tx, { tenantId, actorType: "USER", actorId: userId, action, entityType: "Patient", entityId: randomUUID(), requestId }));

  it("recognises what this person already did, and only that", async () => {
    const id = randomUUID();
    expect(await alreadyDone({ tenantId, userId }, id)).toBe(false);
    await write(id, "patient.created");
    expect(await alreadyDone({ tenantId, userId }, id)).toBe(true);
    expect(await alreadyDone({ tenantId, userId: other }, id)).toBe(false);
    expect(await alreadyDone({ tenantId: randomUUID(), userId }, id)).toBe(false);
    expect(await alreadyDone({ tenantId, userId }, randomUUID())).toBe(false);
  });

  it("a real registration leaves its id in the audit trail", async () => {
    const id = randomUUID();
    const r = await registerPatient(desk, { lastName: "Sintetikov", firstName: "Takror", birthDate: "1961-02-03", sex: "MALE" }, { confirmNotDuplicate: true, consents: [] }, { ...META, requestId: id });
    expect(r.ok).toBe(true);
    expect(await alreadyDone({ tenantId, userId }, id)).toBe(true);
  });

  it("looking at a record is not a change", async () => {
    const id = randomUUID();
    await write(id, "patient.viewed");
    await write(id, "emr.exported_fhir");
    expect(await alreadyDone({ tenantId, userId }, id)).toBe(false);
  });

  it("only a well-formed id counts, and the way back stays inside the clinic", () => {
    const id = randomUUID();
    expect(submissionId(new Headers({ [REQUEST_ID_HEADER]: id }))).toBe(id);
    expect(submissionId(new Headers({ [REQUEST_ID_HEADER]: "x' OR 1=1" }))).toBeNull();
    expect(backTo("https://a.test/c/demo/patients/new?x=1", "demo")).toBe("/c/demo/patients/new?x=1");
    expect(backTo("https://a.test/c/demolition", "demo")).toBe("/c/demo");
    expect(backTo("https://a.test/login", "demo")).toBe("/c/demo");
    expect(backTo(null, "demo")).toBe("/c/demo");
  });
});

describe("open screens survive an update", () => {
  it("form ids do not change from build to build, and nothing secret depends on their key", () => {
    expect(fs.readFileSync("next.config.ts", "utf8")).toContain('NEXT_SERVER_ACTIONS_ENCRYPTION_KEY = "X6qvzX2alwk0iEJE3cL3HKCcQhzK79ccyl6fNOZhcNA="');
    const files = (fs.readdirSync("src", { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.startsWith("generated"));
    // "use server" only as the first line of a file: an action inside a component would send its variables encrypted with that key.
    const inline = files.filter((f) => /^[ \t]+["']use server["']/m.test(fs.readFileSync(path.join("src", f), "utf8")));
    expect(inline).toEqual([]);
  });
});
