import { sanitizePolygonName } from "./polygon-name";

describe("sanitizePolygonName", () => {
  it.each([
    ["leading and trailing spaces", "  North Field  ", "North Field"],
    ["repeated spaces", "North   Field", "North Field"],
    ["tabs and line breaks", "North\tField\r\n2", "North Field 2"],
    ["non-breaking and other Unicode spaces", "North\u00A0Field\u2003\u202F2", "North Field 2"],
    ["control characters", "North\u0000 Fi\u0007eld\u0085", "North Field"],
    ["zero-width characters and BOM", "\uFEFFNor\u200Bth Fi\u2060eld", "North Field"],
    ["bidi marks and soft hyphens", "\u200ENorth Fi\u00ADeld\u200F", "North Field"],
    ["decomposed accents", "Cafe\u0301", "Café"],
    ["blank names", " \t\u00A0\u200B", null]
  ])("cleans %s", (_, name, expected) => {
    expect(sanitizePolygonName(name)).toBe(expected);
  });

  it("keeps joiners that scripts and emoji need", () => {
    expect(sanitizePolygonName("می\u200Cخواهم")).toBe("می\u200Cخواهم");
    expect(sanitizePolygonName("👩\u200D🌾")).toBe("👩\u200D🌾");
  });

  it("returns null for null", () => {
    expect(sanitizePolygonName(null)).toBeNull();
  });
});
