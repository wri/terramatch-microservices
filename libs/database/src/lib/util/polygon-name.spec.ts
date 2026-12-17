import { sanitizePolygonName } from "./polygon-name";

describe("sanitizePolygonName", () => {
  it.each([
    ["leading and trailing spaces", "  North Field  ", "North Field"],
    ["repeated spaces", "North   Field", "North Field"],
    ["tabs and line breaks", "North\tField\r\n2", "North Field 2"],
    ["non-breaking and other Unicode spaces", "North Field  2", "North Field 2"],
    ["control characters", "North\u0000 Fi\u0007eld\u0085", "North Field"],
    ["zero-width characters and BOM", "﻿Nor​th Fi⁠eld", "North Field"],
    ["bidi marks and soft hyphens", "‎North Fi­eld‏", "North Field"],
    ["decomposed accents", "Café", "Café"],
    ["blank names", " \t ​", null]
  ])("cleans %s", (_, name, expected) => {
    expect(sanitizePolygonName(name)).toBe(expected);
  });

  it("keeps joiners that scripts and emoji need", () => {
    expect(sanitizePolygonName("می‌خواهم")).toBe("می‌خواهم");
    expect(sanitizePolygonName("👩‍🌾")).toBe("👩‍🌾");
  });

  it("returns null for null", () => {
    expect(sanitizePolygonName(null)).toBeNull();
  });
});
