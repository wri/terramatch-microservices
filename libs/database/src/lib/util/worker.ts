/**
 * A worker deployment runs a service's image with the WORKER env var set to its role, and only
 * processes that role's queue. A service's API deployment leaves WORKER unset. The deploy workflow
 * sets the role through TM_WORKER in cdk/service-stack.
 */
export const SCHEDULED_EXPORTS_WORKER = "scheduled-exports";

/** This process's worker role, or undefined for a service's API deployment. */
export const getWorker = () => process.env["WORKER"];
