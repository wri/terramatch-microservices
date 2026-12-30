import { repairMojibake } from "./repair-mojibake.util";

describe("repairMojibake", () => {
  it.each([
    ["ForÃªt", "Forêt"],
    ["riviÃ¨re gahwazi", "rivière gahwazi"],
    ["mÅ©tahi", "mũtahi"],
    ["CÃ´te dâ€™Ivoire", "Côte d’Ivoire"],
    ["ForÃƒÂªt", "Forêt"],
    ["ForÃƒÆ’Ã‚Âªt", "Forêt"],
    ["ï¿½", "�"]
  ])("repairs %s", (corrupted, expected) => {
    expect(repairMojibake(corrupted)).toBe(expected);
  });

  it.each(["Plot 1", "Forêt Classée", "Côte d’Ivoire", "mũtahi", "For�t"])("leaves %s unchanged", name => {
    expect(repairMojibake(name)).toBeNull();
  });
});
