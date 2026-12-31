// One off scripts for running in the REPL. Should be cleared out occasionally once they've been
// run in all relevant environments.

// To add a new one-off script:
// * Create a script in this directory with the command to run exported
// * Start the script file name with the date that the script was created so we have some sense
//   of how old each script is.
// * Export script in this index file - it will be added to the `oneOff` context member in the REPL,
//   which means it will be runnable in the REPL at > await oneOff.fooScript()

export { migrateRestorationData } from "./2026-02-20-migrateRestorationData";
export { fixTaskStatuses } from "./2026-02-20-fixTaskStatuses";
export { migrateProjectCountry } from "./2026-02-25-migrateProjectCountry";
export { migrateFinancialReports } from "./2026-03-02-migrateFinancialReports";
export { fixSiteReportTrees } from "./2026-03-17-fixSiteReportTrees";
export { cleanupReportAuditLogs } from "./2026-03-17-cleanupReportAuditLogs";
export { migrateFormQuestionsMonetaryInputType } from "./2026-04-13-migrateFormQuestionsMonetaryInputType";
export { updateImageUrls } from "./2026-04-30-updateImageUrls";
export { reportDefaultValues } from "./2026-05-04-reportDefaultValues";
export { dedupeProjectReportDocuments } from "./2026-04-29-dedupeProjectReportDocuments";
export { fixFFAggregateQuestions } from "./2026-05-11-fixFFAggregateQuestions";
export { renameSitePolygonStatuses } from "./2026-05-18-renameSitePolygonStatuses";
export { restoreDeletedProjects } from "./2026-05-20-restoreDeletedProjects";
export { migrateProjectLinkages } from "./2026-05-21-migrateProjectLinkages";
export { importProjectCohortLandscape } from "./2026-05-28-importProjectCohortLandscape";
export { importProjectSummary } from "./2026-06-16-importProjectSummary";
export { importInvestmentSplits } from "./2026-06-17-importInvestmentSplits";
export { reassignVokenelSites } from "./2026-06-17-reassignVokenelSites";
export { trackingImport } from "./2026-06-04-trackingImport";
export { updateRequestDataFix } from "./2026-06-23-updateRequestDataFix";
export { useQuestionName } from "./2026-06-25-useQuestionName";
export { importTerraFundProjects, importTerraFundTreeSpecies } from "./2026-07-01-importTerraFundContractData";
export { seedAboutSections } from "./2026-07-13-seedAboutSections";
export { updateDisturbanceReportMonetaryDamageField } from "./2026-07-15-updateDisturbanceReportMonetaryDamagefield";
export { moveTrackingDataTreesGoal } from "./2026-07-23-moveTrackingDataTreesGoal";
export { migrateReportTasks } from "./2026-07-29-migrateReportTasks";
export { importPolygonDataSubmission, importProjectQaStatuses } from "./2026-07-29-importPolygonHandoffStatuses";
export { renameEntityStatusSlugs } from "./2026-08-08-renameEntityStatusSlugs";
export { cleanupOrphanedI18nItems } from "./2026-08-10-cleanupOrphanedI18nItems";
export { convertBioeconomyProductQuestionsToText } from "./2026-08-14-convertBioeconomyProductQuestionsToText";
export { alignTaskReportDueAt } from "./2026-08-17-alignTaskReportDueAt";
export { clearNothingToReportReports } from "./2026-08-17-clearNothingToReportReports";
export { backfillPpcProjectLandUseAndStrategy } from "./2026-08-18-backfillPpcProjectLandUseAndStrategy";
export { importInvestmentData } from "./2026-09-03-importInvestmentData";
export { updateInvestmentSplitsAmount } from "./2026-09-03-updateInvestmentSplitsAmount";
export { reassignPolygonCommentsToBase } from "./2026-09-21-reassignPolygonCommentsToBase";
export { resyncDisturbancePolygonLinks } from "./2026-09-28-resyncDisturbancePolygonLinks";
export { clearStaleDraftUpdateRequestStatuses } from "./2026-09-30-clearStaleDraftUpdateRequestStatuses";
export { createGliComponentsOptionList } from "./2026-10-05-createGliComponentsOptionList";
export { deleteAllNotifications } from "./2026-10-20-deleteAllNotifications";
export { backfillInviteNamesFromUsers } from "./2026-10-29-backfillInviteNamesFromUsers";
export { migrateNonApprovedUpdateStatuses } from "./2026-11-04-migrateNonApprovedUpdateStatuses";
export { migrateTerrafundNonProfits } from "./2026-11-04-migrateTerrafundNonProfits";
export { renameFrameworks } from "./2026-11-05-renameFrameworks";
export { createOrganisationForm } from "./2026-11-12-createOrganisationForm";
export { generateSrpReports } from "./2026-12-01-generateSrpReports";
export { convertProfileImagePositionToRatio } from "./2026-12-02-convertProfileImagePositionToRatio";
export { archiveTerrafundCohort1 } from "./2026-12-03-archiveTerrafundCohort1";
export { migrateProjectStates } from "./2026-12-03-migrateProjectStates";
export { migrateNonProfitBudgetToRevenue } from "./2026-12-15-migrateNonProfitBudgetToRevenue";
export { migrateExchangeRates } from "./2026-12-15-migrateExchangeRates";
export { cleanupFinancialExchangeRates } from "./2026-12-15-cleanupFinancialExchangeRates";
export { wrapMultiChoiceScalars } from "./2026-12-14-wrapMultiChoiceScalars";
export { splitFinancialIndicatorQuestions } from "./2026-12-15-splitFinancialIndicatorQuestions";
export { migrateAuditStatusStatusAndType } from "./2026-12-18-migrateAuditStatusStatusAndType";
export { backfillAuditStatusUserId } from "./2026-12-18-backfillAuditStatusUserId";
export { backfillAuditStatusCreators } from "./2026-12-22-backfillAuditStatusCreators";
export { cleanupHbfPracticeAndLandUse } from "./2026-12-29-cleanupHbfPracticeAndLandUse";
