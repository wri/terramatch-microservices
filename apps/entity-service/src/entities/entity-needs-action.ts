import { Op, WhereOptions } from "sequelize";
import { APPROVED, DRAFT, INFORMATION_REQUIRED } from "@terramatch-microservices/database/constants/status";

export const ENTITY_NEEDS_ACTION_STATUSES = [DRAFT, INFORMATION_REQUIRED] as const;
export type EntityNeedsActionStatus = (typeof ENTITY_NEEDS_ACTION_STATUSES)[number];

type EntityStatusAttributes = { status: string; updateRequestStatus: string | null };

const isNeedsActionStatus = (status: string) => (ENTITY_NEEDS_ACTION_STATUSES as readonly string[]).includes(status);

// Sites and nurseries need action when their effective status is a draft or needs information. The effective
// status is the change request's only while the entity itself is approved, and a draft change request is ignored.
export const entityNeedsAction = ({ status, updateRequestStatus }: EntityStatusAttributes) =>
  isNeedsActionStatus(status) || (status === APPROVED && updateRequestStatus === INFORMATION_REQUIRED);

/**
 * Matches the entities that need action and whose effective status is one of the given statuses (all of them if none
 * are given).
 */
export const entityNeedsActionWhere = (statuses?: string | string[]): WhereOptions => {
  const requested = statuses == null ? [] : ([] as string[]).concat(statuses);
  const selected = ENTITY_NEEDS_ACTION_STATUSES.filter(status => requested.length === 0 || requested.includes(status));
  const clauses: WhereOptions[] = [];
  if (selected.length > 0) clauses.push({ status: { [Op.in]: selected } });
  if (selected.includes(INFORMATION_REQUIRED))
    clauses.push({ status: APPROVED, updateRequestStatus: INFORMATION_REQUIRED });
  // An empty Op.or matches nothing.
  return { [Op.or]: clauses };
};
