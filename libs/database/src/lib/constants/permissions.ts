import { InternalServerErrorException } from "@nestjs/common";
import { Dictionary, uniq } from "lodash";

// This file is the source of truth for roles and permissions. Users hold a list of role names
// (`users.roles`), and their permissions are derived from that list using ROLES below.

export const PERMISSIONS = {
  "framework-ppc": "Framework PPC",
  "framework-terrafund-non-profits": "Framework Terrafund Non-Profits",
  "framework-terrafund-enterprises": "Framework Terrafund Enterprises",
  "framework-hbf": "Framework Harit Bharat Fund",
  "framework-epa-ghana-pilot": "Framework EPA Ghana Pilot",
  "framework-fundo-flora": "Framework Fundo Flora",
  "framework-wcb": "Framework WCB",
  "framework-barka-fund": "Framework Barka Fund",
  "framework-polygon-monitoring": "Framework Polygon Monitoring",
  "custom-forms-manage": "Manage custom forms",
  "users-manage": "Manage users",
  "users-access-manage": "Manage user roles",
  "manage-own": "Manage own",
  "projects-read": "Read all projects",
  "polygons-manage": "Manage polygons",
  "polygons-manage-own": "Manage own polygons",
  "media-manage": "Manage media",
  "view-dashboard": "View dashboard",
  "projects-manage": "Manage projects"
} as const;

export type Permission = keyof typeof PERMISSIONS;

export const ROLES = {
  "admin-super": [
    "framework-ppc",
    "framework-terrafund-non-profits",
    "framework-terrafund-enterprises",
    "framework-hbf",
    "framework-epa-ghana-pilot",
    "framework-fundo-flora",
    "framework-wcb",
    "framework-barka-fund",
    "framework-polygon-monitoring",
    "custom-forms-manage",
    "users-manage",
    "users-access-manage"
  ],
  "admin-ppc": ["framework-ppc", "users-manage"],
  "admin-terrafund": ["framework-terrafund-non-profits", "framework-terrafund-enterprises", "users-manage"],
  "admin-hbf": ["framework-hbf", "users-manage"],
  "admin-epa-ghana-pilot": ["framework-epa-ghana-pilot", "users-manage"],
  "admin-fundo-flora": ["framework-fundo-flora", "users-manage"],
  "admin-wcb": ["framework-wcb", "users-manage"],
  "admin-barka-fund": ["framework-barka-fund", "users-manage"],
  "admin-polygon-monitoring": ["framework-polygon-monitoring", "users-manage"],
  "project-developer": ["manage-own"],
  "project-manager": ["projects-manage"],
  "greenhouse-service-account": ["projects-read", "polygons-manage-own", "media-manage"],
  "research-service-account": ["projects-read", "polygons-manage"],
  government: ["view-dashboard"],
  funder: ["view-dashboard"]
} as const satisfies Dictionary<readonly Permission[]>;

export type RoleSlug = keyof typeof ROLES;

export const ROLE_SLUGS = Object.keys(ROLES) as RoleSlug[];

/** User-facing display names for each role. */
export const ROLE_NAMES: Record<RoleSlug, string> = {
  "admin-super": "Super Admin",
  "admin-ppc": "PPC Admin",
  "admin-terrafund": "TerraFund Admin",
  "admin-hbf": "HBF Admin",
  "admin-epa-ghana-pilot": "EPA Ghana Pilot Admin",
  "admin-fundo-flora": "Fundo Flora Admin",
  "admin-wcb": "WCB Admin",
  "admin-barka-fund": "Barka Fund Admin",
  "admin-polygon-monitoring": "Polygon Monitoring Admin",
  "project-developer": "Project Developer",
  "project-manager": "Project Manager",
  "greenhouse-service-account": "Greenhouse Service Account",
  "research-service-account": "Research Service Account",
  government: "Government",
  funder: "Funder"
};

export const isValidRole = (role: string): role is RoleSlug => ROLE_SLUGS.includes(role as RoleSlug);

/** The only roles that may be combined with other roles; all other roles must be held alone. */
export const FRAMEWORK_ADMIN_ROLES = [
  "admin-barka-fund",
  "admin-epa-ghana-pilot",
  "admin-fundo-flora",
  "admin-hbf",
  "admin-polygon-monitoring",
  "admin-ppc",
  "admin-terrafund",
  "admin-wcb"
] as const satisfies readonly RoleSlug[];

export const isValidRoleCombination = (roles: string[]) =>
  roles.length <= 1 || roles.every(role => (FRAMEWORK_ADMIN_ROLES as readonly string[]).includes(role));

/**
 * Request DTOs validate role combinations; this guards service code paths that set roles in case
 * one is reached without that validation.
 */
export const assertValidRoleCombination = (roles: string[]) => {
  if (!isValidRoleCombination(roles)) {
    throw new InternalServerErrorException(`Invalid role combination: ${roles.join(", ")}`);
  }
};

export const getPermissionsForRoles = (roles: string[]) => uniq(roles.filter(isValidRole).flatMap(role => ROLES[role]));
