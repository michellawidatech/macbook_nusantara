/**
 * What makes a customer record enough to collect a debt from, and what the
 * app calls them (owner ask 2026-09-24: *"they need to add names or phone
 * number (either is fine)"*).
 */
import { describe, expect, it } from "vitest";
import {
  customerLabel,
  customerLine,
  customerWithPhone,
  hasContact,
  phoneKey,
} from "../src/lib/customers.js";

describe("a customer is a name or a phone number", () => {
  it("is enough with either, and nothing with neither", () => {
    expect(hasContact({ name: "Budi", phone: "" })).toBe(true);
    expect(hasContact({ name: "", phone: "+62811223344" })).toBe(true);
    // The B2Soft customers: a name and no number.
    expect(hasContact({ name: "Budi" })).toBe(true);
    expect(hasContact({ name: "  ", phone: " " })).toBe(false);
    expect(hasContact({})).toBe(false);
    expect(hasContact({ name: null, phone: null })).toBe(false);
  });

  it("is called by name, or by number when that is all there is", () => {
    expect(customerLabel({ name: "Budi", phone: "+62811223344" })).toBe("Budi");
    expect(customerLabel({ name: "", phone: "+62811223344" })).toBe(
      "+62811223344",
    );
    expect(customerLabel({ name: " Budi ", phone: "" })).toBe("Budi");
    expect(customerLabel({})).toBe("");
  });

  it("lists name and number for a picker, without printing one twice", () => {
    expect(customerLine({ name: "Budi", phone: "+62811223344" })).toBe(
      "Budi · +62811223344",
    );
    expect(customerLine({ name: "Budi", phone: "" })).toBe("Budi");
    expect(customerLine({ name: "", phone: "+62811223344" })).toBe(
      "+62811223344",
    );
    // A label already resolved to the number, handed back with the number.
    expect(customerLine({ name: "+62811223344", phone: "+62811223344" })).toBe(
      "+62811223344",
    );
  });
});

describe("a phone number names one customer (owner report 2026-12-01)", () => {
  const shop = [
    { id: "c1", name: "Ardi", phone: "+6285272344555" },
    { id: "c2", name: "Zarifah", phone: "082128795145" },
    { id: "c3", name: "Budi", phone: "" },
    { id: "c4", name: "Reval", phone: "0895-3107-1127" },
  ];

  it("reads 08…, +62… and 62… as one number", () => {
    expect(phoneKey("0812-1029 7405")).toBe("6281210297405");
    expect(phoneKey("+62 812 1029 7405")).toBe("6281210297405");
    expect(phoneKey("6281210297405")).toBe("6281210297405");
    expect(phoneKey("")).toBe("");
    expect(phoneKey(null)).toBe("");
  });

  it("finds the customer a number is already saved under, however it is spelt", () => {
    expect(customerWithPhone(shop, "082128795145")?.id).toBe("c2");
    expect(customerWithPhone(shop, " 0852 7234 4555 ")?.id).toBe("c1");
    expect(customerWithPhone(shop, "08953107 1127")?.id).toBe("c4");
    expect(customerWithPhone(shop, "081100000000")).toBeUndefined();
  });

  it("never matches on an empty number, and leaves out the record being edited", () => {
    expect(customerWithPhone(shop, "")).toBeUndefined();
    expect(customerWithPhone(shop, "  ")).toBeUndefined();
    expect(customerWithPhone(shop, "082128795145", "c2")).toBeUndefined();
  });
});
