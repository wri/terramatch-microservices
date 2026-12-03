import { Op, WhereOptions } from "sequelize";
import { APPROVED, DRAFT, INFORMATION_REQUIRED } from "@terramatch-microservices/database/constants/status";

const ENTITY_NEEDS_ACTION_STATUSES = [DRAFT, INFORMATION_REQUIRED];

type EntityStatusAttributes = { status: string; updateRequestStatus: string | null };

// Sites and nurseries need action when their effective status is a draft or needs information. The effective
// status is the change request's only while the entity itself is approved, and a draft change request is ignored.
export const entityNeedsAction = ({ status, updateRequestStatus }: EntityStatusAttributes) =>
  ENTITY_NEEDS_ACTION_STATUSES.includes(status) ||
  (status === APPROVED && updateRequestStatus === INFORMATION_REQUIRED);

export const ENTITY_NEEDS_ACTION_WHERE: WhereOptions = {
  [Op.or]: [
    { status: { [Op.in]: ENTITY_NEEDS_ACTION_STATUSES } },
    { status: APPROVED, updateRequestStatus: INFORMATION_REQUIRED }
  ]
};
