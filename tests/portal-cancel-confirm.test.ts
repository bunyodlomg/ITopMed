import { beforeEach, describe, expect, it, vi } from "vitest";

// The action's own rule only: the session, the database policy and the 2-hour limit are tested in portal.test.ts.
const cancelMyAppointment = vi.fn(async () => undefined);
vi.mock("@/server/portal/guards", () => ({
  requirePatient: vi.fn(async () => ({ tenant: { slug: "synthetic" } })),
  getPortalTenant: vi.fn(),
}));
vi.mock("@/server/portal/data", () => ({ cancelMyAppointment, grantMyConsent: vi.fn(), withdrawMyConsent: vi.fn() }));
vi.mock("@/server/http", () => ({ requestMeta: vi.fn(async () => ({ ip: null, userAgent: null })) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { portalCancelAction } = await import("@/app/portal-actions");

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};

describe("patient cancels a visit", () => {
  beforeEach(() => cancelMyAppointment.mockClear());

  it("only through the confirmation question: one stray tap cancels nothing", async () => {
    const id = "01a1fc59-3f64-77f3-b6d4-17c6ef52e654";
    const stray = await portalCancelAction({}, form({ $slug: "synthetic", appointmentId: id }));
    expect(stray.ok).toBeFalsy();
    expect(cancelMyAppointment).not.toHaveBeenCalled();

    const confirmed = await portalCancelAction({}, form({ $slug: "synthetic", appointmentId: id, confirm: "yes" }));
    expect(confirmed.ok).toBe(true);
    expect(cancelMyAppointment).toHaveBeenCalledTimes(1);
  });
});
