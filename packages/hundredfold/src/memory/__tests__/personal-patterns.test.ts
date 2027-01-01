import { describe, expect, it } from "vitest";
import { personalSign } from "../personal-patterns.js";
import { PERSONAL, WORK } from "./fixtures/personal-entries.js";

const flagged = (entries: readonly string[]) => entries.filter((text) => personalSign(text) !== null);

describe("the personal-looking check (research R7)", () => {
  it("is right at least four times in five about what it flags, and finds most of what is personal", () => {
    const right = flagged(PERSONAL).length;
    const wrong = flagged(WORK).length;
    const precision = right / (right + wrong);
    const recall = right / PERSONAL.length;
    console.log(`personal check: ${right} of ${PERSONAL.length} personal flagged, ${wrong} of ${WORK.length} work entries flagged; precision ${precision.toFixed(3)}, recall ${recall.toFixed(3)}`);
    expect(precision).toBeGreaterThanOrEqual(0.8);
    expect(recall).toBeGreaterThanOrEqual(0.8);
  });

  it("reads a card number that has its expiry after it", () => {
    for (const text of ["Card 4111 1111 1111 1111 09/29 cvv 123", "4111111111111111 09/29", "3782 822463 10005 09/29"]) {
      expect([text, personalSign(text)]).toEqual([text, "Looks personal: it holds a bank-card or account number."]);
    }
    expect(personalSign("Build 4111 1111 1111 1113 07/29 passed")).toBeNull();
  });

  it("never quotes the entry in its reason", () => {
    for (const text of flagged(PERSONAL)) expect(personalSign(text)).toMatch(/^Looks personal: it (speaks of|holds)[^0-9@]*\.$/);
  });
});
