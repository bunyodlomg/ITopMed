import { describe, expect, it } from "vitest";
import { paidEarlier } from "@/lib/receipt";

describe("paidEarlier", () => {
  const lines = [{ invoiceId: "a", totalMinor: 300n }, { invoiceId: "a", totalMinor: 200n }, { invoiceId: "b", totalMinor: 100n }];
  it("is nothing when everything was paid today", () => {
    expect(paidEarlier({ paidTodayLines: lines, paidToday: [{ invoiceId: "a", amountMinor: 500n }, { invoiceId: "b", amountMinor: 100n }], open: [] })).toBe(0n);
  });
  it("counts the part of a finished bill paid before today", () => {
    expect(paidEarlier({ paidTodayLines: lines, paidToday: [{ invoiceId: "a", amountMinor: 150n }, { invoiceId: "a", amountMinor: 50n }, { invoiceId: "b", amountMinor: 100n }], open: [] })).toBe(300n);
  });
  it("does not take a remaining debt for an earlier payment", () => {
    expect(paidEarlier({ paidTodayLines: lines, paidToday: [{ invoiceId: "a", amountMinor: 200n }, { invoiceId: "b", amountMinor: 100n }], open: [{ id: "a", paidMinor: 250n }] })).toBe(50n);
  });
  it("ignores money above the bill that is waiting to be returned", () => {
    expect(paidEarlier({ paidTodayLines: [lines[2]!], paidToday: [{ invoiceId: "b", amountMinor: 400n }], open: [] })).toBe(0n);
  });
});
