export const VERIFICATION_METHODS = ["field", "not-verified", "remote"] as const;
export type VerificationMethod = (typeof VERIFICATION_METHODS)[number];

export const PROJECT_PHASES = ["baseline", "early-insights", "endline"] as const;
export type ProjectPhase = (typeof PROJECT_PHASES)[number];
