import { describe, expect, it } from "vitest";
import {
  actionResult,
  classifyReplay,
  fieldName,
  hasSecretField,
  MAX_ENVELOPE_BYTES,
  newDeviceKey,
  packBody,
  pickHeaders,
  seal,
  unpackBody,
  unseal,
  visibleFields,
  type Envelope,
} from "@/lib/offline/codec";

/** Offline outbox: what is kept on a device, how it is protected, and how the server's answer is judged. */

const h = (o: Record<string, string> = {}) => new Headers(o);
const flight = (result: unknown) => `0:{"a":"$@1","f":"","b":"build-1","q":"","i":false}\n1:${JSON.stringify(result)}\n`;

describe("offline outbox codec", () => {
  it("round-trips a FormData body with text and a file", async () => {
    const fd = new FormData();
    fd.append("1_$ACTION_ID_abc", "");
    fd.append("1_fullName", "Test Bemor");
    fd.append("1_note", "multi\nline «matn» ўзбек");
    fd.append("1_file", new Blob([new Uint8Array([1, 2, 3, 250])], { type: "application/pdf" }), "scan.pdf");
    const packed = await packBody(fd);
    expect(packed?.kind).toBe("form");
    const back = unpackBody(packed!) as FormData;
    expect(back.get("1_fullName")).toBe("Test Bemor");
    expect(back.get("1_note")).toBe("multi\nline «matn» ўзбек");
    const file = back.get("1_file") as File;
    expect(file.name).toBe("scan.pdf");
    expect(file.type).toBe("application/pdf");
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([1, 2, 3, 250]);
  });

  it("packs string bodies and refuses streams", async () => {
    expect(await packBody('["$K1"]')).toEqual({ kind: "text", text: '["$K1"]' });
    expect(await packBody(undefined)).toEqual({ kind: "none" });
    expect(await packBody(new ReadableStream())).toBeNull();
  });

  it("encrypts with a non-extractable key; tampering or another key fails", async () => {
    const key = await newDeviceKey();
    expect(key.extractable).toBe(false);
    const env: Envelope = { v: 1, url: "/c/demo/desk", headers: { "next-action": "abc" }, label: "Desk", body: { kind: "text", text: "Test Bemor" } };
    const { iv, data } = await seal(key, env);
    expect(new TextDecoder().decode(data)).not.toContain("Test Bemor");
    expect(await unseal(key, iv, data)).toEqual(env);

    const tampered = new Uint8Array(data.slice(0));
    tampered[0] = tampered[0]! ^ 1;
    await expect(unseal(key, iv, tampered.buffer)).rejects.toThrow();
    await expect(unseal(await newDeviceKey(), iv, data)).rejects.toThrow();
  });

  it("refuses oversized envelopes", async () => {
    const key = await newDeviceKey();
    const big: Envelope = { v: 1, url: "/", headers: {}, label: "", body: { kind: "text", text: "x".repeat(MAX_ENVELOPE_BYTES + 1) } };
    await expect(seal(key, big)).rejects.toThrow(RangeError);
  });

  it("never queues passwords or codes", () => {
    for (const name of ["1_password", "1_newPassword", "1_parol", "1_token", "1_code", "1_otp"]) {
      const fd = new FormData();
      fd.append(name, "x");
      expect(hasSecretField(fd), name).toBe(true);
    }
    const ok = new FormData();
    ok.append("1_fullName", "A");
    ok.append("1_icdCode10", "J06");
    ok.append("1_passport", "AA1234567");
    ok.append("1_pinfl", "12345678901234");
    expect(hasSecretField(ok)).toBe(false);
  });

  it("keeps only the routing headers", () => {
    expect(pickHeaders({ Accept: "text/x-component", "Next-Action": "id1", Cookie: "s=1", "Next-Router-State-Tree": "%5B%5D", "X-Other": "1" })).toEqual({
      accept: "text/x-component",
      "next-action": "id1",
      "next-router-state-tree": "%5B%5D",
    });
    expect(pickHeaders(new Headers({ "next-action": "z" }))).toEqual({ "next-action": "z" });
  });

  it("shows the user what they typed, without internal fields", () => {
    expect(fieldName("12_phone")).toBe("phone");
    expect(fieldName("_1_lastName")).toBe("lastName");
    expect(visibleFields({ body: { kind: "none" }, shown: [{ name: "Familiya", value: "Test" }] })).toEqual([{ name: "Familiya", value: "Test" }]);
    const fields = visibleFields({ body: {
      kind: "form",
      parts: [
        ["1_$ACTION_ID_abc", { t: "s", v: "" }],
        ["1_$slug", { t: "s", v: "demo" }],
        ["0", { t: "s", v: '["$K1"]' }],
        ["1_fullName", { t: "s", v: "Test Bemor" }],
        ["1_empty", { t: "s", v: " " }],
        ["1_photo", { t: "f", name: "a.png", type: "image/png", data: "" }],
      ],
    } });
    expect(fields).toEqual([{ name: "fullName", value: "Test Bemor" }]);
  });
});

describe("judging a replayed action", () => {
  it("reads the action result row", () => {
    expect(actionResult(flight({ ok: true, nonce: 1 }))).toEqual({ ok: true, nonce: 1 });
    expect(actionResult("garbage")).toBeNull();
  });

  it("success deletes the local copy", () => {
    expect(classifyReplay({ status: 200, headers: h(), text: flight({ ok: true, message: "clinic.desk.saved" }) })).toEqual({ kind: "done" });
    expect(classifyReplay({ status: 303, headers: h({ "x-action-redirect": "/c/demo/patients/p1;push" }), text: "" })).toEqual({ kind: "done" });
    expect(classifyReplay({ status: 200, headers: h(), text: flight("$undefined") })).toEqual({ kind: "done" });
  });

  it("a validation or rule error is kept for the user, with its message", () => {
    expect(classifyReplay({ status: 200, headers: h(), text: flight({ message: "clinic.desk.duplicateFound", messageValues: { n: 2 } }) })).toEqual({
      kind: "rejected",
      message: "clinic.desk.duplicateFound",
      values: { n: 2 },
    });
    expect(classifyReplay({ status: 200, headers: h(), text: flight({ fieldErrors: { phone: "validation.phone" } }) })).toEqual({ kind: "rejected", message: "offline.checkForm" });
  });

  it("an ended session waits for the same user to sign in", () => {
    expect(classifyReplay({ status: 303, headers: h({ "x-action-redirect": "/login;replace" }), text: "" })).toEqual({ kind: "signin" });
    expect(classifyReplay({ status: 303, headers: h({ "x-action-redirect": "https://x.test/login?next=%2Fc;push" }), text: "" })).toEqual({ kind: "signin" });
    expect(classifyReplay({ status: 401, headers: h(), text: "" })).toEqual({ kind: "signin" });
  });

  it("an app update that removed the action is reported, not retried forever", () => {
    expect(classifyReplay({ status: 404, headers: h({ "x-nextjs-action-not-found": "1" }), text: "" })).toEqual({ kind: "outdated" });
  });

  it("server trouble is retried later", () => {
    for (const status of [500, 502, 503, 504, 429]) expect(classifyReplay({ status, headers: h(), text: "" }).kind).toBe("retry");
  });
});
