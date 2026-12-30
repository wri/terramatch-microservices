// Control characters other than whitespace, and invisible format characters (zero-width space, BOM, bidi marks, soft
// hyphen). ZWNJ and ZWJ are kept because Persian, Indic scripts and emoji need them.
const INVISIBLE_CHARACTERS = /[^\P{Cc}\t\n\v\f\r]|[^\P{Cf}\u200C\u200D]/gu;

export const sanitizePolygonName = (name: string | null) => {
  if (name == null) return null;

  const sanitized = name.normalize("NFC").replace(INVISIBLE_CHARACTERS, "").replace(/\s+/g, " ").trim();
  return sanitized.length === 0 ? null : sanitized;
};
