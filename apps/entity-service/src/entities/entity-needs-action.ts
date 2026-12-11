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

// The statuses that select the needs action groups: approved selects the approved entities with an information
// required change request, together with that update request status.
export const ENTITY_NEEDS_ACTION_FILTER_STATUSES = [...ENTITY_NEEDS_ACTION_STATUSES, APPROVED] as const;
export type EntityNeedsActionFilterStatus = (typeof ENTITY_NEEDS_ACTION_FILTER_STATUSES)[number];

const toArray = (values?: string | string[]) => (values == null ? [] : ([] as string[]).concat(values));

/**
 * Matches the entities that need action in the selected groups: each of the draft and information required statuses,
 * and approved entities with an information required change request. With no statuses (or update request statuses)
 * given, every group they would select is included.
 */
export const entityNeedsActionWhere = (status?: string | string[], updateRequestStatus?: string | string[]) => {
  const statuses = toArray(status);
  const updateRequestStatuses = toArray(updateRequestStatus);
  const selected = ENTITY_NEEDS_ACTION_STATUSES.filter(value => statuses.length === 0 || statuses.includes(value));
  const clauses: WhereOptions[] = [];
  if (selected.length > 0) clauses.push({ status: { [Op.in]: selected } });
  if (
    (statuses.length === 0 || statuses.includes(APPROVED)) &&
    (updateRequestStatuses.length === 0 || updateRequestStatuses.includes(INFORMATION_REQUIRED))
  ) {
    clauses.push({ status: APPROVED, updateRequestStatus: INFORMATION_REQUIRED });
  }
  // An empty Op.or matches nothing.
  return { [Op.or]: clauses } as WhereOptions;
};
