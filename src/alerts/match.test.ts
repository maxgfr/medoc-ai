import { describe, expect, test } from "bun:test";
import type { Alert } from "../../shared/schema";
import type { Item } from "../db/model";
import { concerns, expiryState, unchecked, withAlert } from "./match";

const item = (over: Partial<Item>): Item => ({
  id: "i1",
  profileId: "p1",
  country: "fr",
  medId: "63922956",
  name: "BREVIBLOC",
  addedAt: "2026-01-01",
  ...over,
});

describe("concerns", () => {
  test("expiry states", () => {
    expect(expiryState("2026-10-27", "2026-10-28")).toBe("expired");
    expect(expiryState("2026-11-20", "2026-10-28")).toBe("soon");
    expect(expiryState("2027-06-30", "2026-10-28")).toBe("ok");
    expect(expiryState(undefined, "2026-10-28")).toBe("unknown");
  });

  test("a shortage on a box in the cabinet, an expired box, nothing for used-up boxes", () => {
    const shortage: Alert = {
      id: "a1",
      medIds: ["63922956"],
      kind: "shortage",
      title: "Rupture de stock",
    };
    const restored: Alert = {
      id: "a2",
      medIds: ["63922956"],
      kind: "restored",
      title: "Remise à disposition",
    };
    const out = concerns(
      [item({ expiry: "2026-10-01" }), item({ id: "i2", finishedAt: "2026-10-02" })],
      [],
      { fr: [shortage, restored], us: [{ ...shortage, id: "a3" }] },
      "2026-10-28",
    );
    expect(out.map((c) => c.kind)).toEqual(["shortage", "expired"]);
    expect(out[0]?.alert?.id).toBe("a1");
  });

  test("every box of a medicine under a shortage is a box with an alert", () => {
    const boxes = [
      item({}),
      item({ id: "i2", lot: "B" }),
      item({ id: "i3", medId: "60234100", expiry: "2026-10-01" }),
    ];
    const shortage: Alert = { id: "a1", medIds: ["63922956"], kind: "shortage", title: "Rupture" };
    const out = concerns(boxes, [], { fr: [shortage] }, "2026-10-28");
    // Told once, whatever the number of boxes.
    expect(out.map((c) => c.kind)).toEqual(["shortage", "expired"]);
    expect(boxes.filter((b) => withAlert(b, out)).map((b) => b.id)).toEqual(["i1", "i2"]);
  });

  test("the countries of the boxes in use whose alerts were not read, and no other", () => {
    const boxes = [item({}), item({ id: "i2", country: "us", finishedAt: "2026-10-02" })];
    const check = (by: Parameters<typeof unchecked>[2], unread: Parameters<typeof unchecked>[3]) =>
      unchecked(boxes, [], by, unread, "2026-10-28");
    expect(check({ fr: [] }, ["us", "de"])).toEqual([]);
    expect(check({ de: [] }, ["fr"])).toEqual(["fr"]);
    // Read before, but not this time.
    expect(check({ fr: [] }, ["fr"])).toEqual(["fr"]);
  });
});
