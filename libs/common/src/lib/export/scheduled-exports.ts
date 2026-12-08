import { FrameworkKey } from "@terramatch-microservices/database/constants";
import { EntityType } from "@terramatch-microservices/database/constants/entities";

/**
 * The twice-daily cached exports. job-service queues them, and the entity-service scheduled exports
 * worker (see SCHEDULED_EXPORTS_WORKER) processes them, reading from the read replica.
 */
export const SCHEDULED_EXPORTS_QUEUE = "scheduledExports";

export const GENERATE_FRAMEWORK_ENTITY_EXPORT = "generateFrameworkEntityExport";
export const GENERATE_APPLICATION_EXPORT = "generateApplicationExport";

export type FrameworkEntityExportData = { frameworkKey: FrameworkKey; entityType: EntityType };
export type ApplicationExportData = { fundingProgrammeId: number };
