/* istanbul ignore file */
import { AirtableEntity } from "./airtable-entity";
import { ResearchTreeCount } from "@terramatch-microservices/database/entities";
import { ColumnMapping } from "../util/types";

const COLUMNS: ColumnMapping<ResearchTreeCount>[] = [
  "id",
  "createdAt",
  "updatedAt",
  {
    airtableColumn: "projectUuid",
    include: [{ association: "project", attributes: ["uuid"] }],
    valueMap: async ({ project }) => project?.uuid
  },
  "verificationMethod",
  "reportedCount",
  "treeCountAdj",
  "upperBounds",
  "lowerBounds",
  "projectPhase"
];

export class ResearchTreeCountEntity extends AirtableEntity<ResearchTreeCount> {
  readonly TABLE_NAME = "Research Tree Count";
  readonly COLUMNS = COLUMNS;
  readonly MODEL = ResearchTreeCount;
  // rs_tree_count has no uuid column
  readonly IDENTITY_COLUMN = "id";
}
