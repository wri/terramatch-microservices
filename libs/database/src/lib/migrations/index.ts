import { QueryInterface } from "sequelize";
import { RunnableMigration } from "umzug";
import { removeOrgConsortium } from "./202604071229-remove-org-consortium";
import { unifyMonetaryDecimal152 } from "./202604081400-unify-monetary-decimal-15-2";
import { revertProjectBudgetColumnsProdTypes } from "./202604151400-revert-project-budget-columns-prod-types";
import { makeAssortedColumnsNullable } from "./202605041703-make-assorted-columns-nullable";
import { tm3300ProjectPolygonHandoff } from "./202605061200-tm-3300-project-polygon-handoff";
import { removeUnusedColumns } from "./202605071434-remove-unused-columns";
import { dropUnusedTables } from "./202605130922-drop-unused-tables";
import { convertProjectCohortToSingleSelect } from "./202605291200-convert-project-cohort-to-single-select";
import { addAuditStatusReadColumn } from "./202606071200-add-audit-status-read-column";
import { addProjectSummaryColumn } from "./202606161200-add-project-summary-column";
import { addSitePolygonSubmissionCycle } from "./202607061200-add-site-polygon-submission-cycle";
import { removeDbTriggers } from "./202607071905-remove-db-triggers";
import { addSitePolygonSiteScopedQueryIndex } from "./202607091100-add-site-polygon-site-scoped-query-index";
import { addProjectQaStatusColumns } from "./202607131530-add-project-qa-status-columns";
import { removeFormDeadline } from "./202607141029-remove-form-deadline";
import { updateV2DisturbancesMonetaryDamageField } from "./202607151029-update-v2-disturbances-monetary-damage-field";
import { addAboutSectionTables } from "./202607131426-add-about-section-tables";
import { addCurrencyColumn } from "./202607151300-add-currency-column";
import { addFundoFloraProjectReportBioeconomyFields } from "./202607161500-add-fundo-flora-project-report-bioeconomy-fields";
import { convertSitePolygonSubmissionCycleToSingleSelect } from "./202607141100-convert-site-polygon-submission-cycle-to-single-select";
import { updateHaritBharatFundReadMoreUrl } from "./202607271530-update-harit-bharat-fund-read-more-url";
import { updateProjectQaStatusNullable } from "./202607281200-update-project-qa-status-nullable";
import { addAboutSectionTextFields } from "./202607301000-add-about-section-text-fields";
import { addLinkTitleTextField } from "./202607301100-add-link-title-text-field";
import { addPolygonGeometryActiveDeletedViews } from "./202608051200-add-polygon-geometry-active-deleted-views";
import { addDisturbanceReportFormUuidToFrameworks } from "./202608041500-add-disturbance-report-form-uuid-to-frameworks";
import { requireAboutSectionText } from "./202608051658-require-about-section-text";
import { removeI18nFieldIdColumns } from "./202608100100-remove-i18n-field-id-columns";
import { addPolygonAttributeTables } from "./202608131700-add-polygon-attribute-tables";
import { nullUpdateRequestStatusDefault } from "./202608132200-null-update-request-status-default";
import { convertBioeconomyProductColumnsToText } from "./202608141200-convert-bioeconomy-product-columns-to-text";
import { updateTasks } from "./202608111527-update-tasks";
import { addIsArchivedToProjectsSitesNurseries } from "./202608241200-add-is-archived-to-projects-sites-nurseries";
import { convertDueAtToDate } from "./202608242200-convert-due-at-to-date";
import { addPolygonGeometryApprovedView } from "./202608251200-add-polygon-geometry-approved-view";
import { addBeneficiariesTrainingTotalColumn } from "./202608251300-add-beneficiaries-training-total-column";
import { addOrderToPolygonAttributeDefinitions } from "./202608191100-add-order-to-polygon-attribute-definitions";
import { removeIsRequiredFromPolygonAttributeDefinitions } from "./202608211200-remove-is-required-from-polygon-attribute-definitions";
import { createUserTasks } from "./202609041522-create-user-tasks";
import { assignFundoFloraCohort2 } from "./202609171430-assign-fundo-flora-cohort-2";
import { convertDeadlineAtToDate } from "./202609181200-convert-deadline-at-to-date";
import { removeApprovedAtColumns } from "./202609181210-remove-approved-at-columns";
import { convertDatetimeToTimestamp } from "./202609181220-convert-datetime-to-timestamp";
import { createRsTreeCount } from "./202609231200-create-rs-tree-count";
import { makeRsTreeCountAdjNullable } from "./202609251200-make-rs-tree-count-adj-nullable";
import { addCriteriaSiteLookupIndexes } from "./202610011200-add-criteria-site-lookup-indexes";
import { createStakeholders } from "./202610041200-create-stakeholders";
import { addUserRolesColumn } from "./202610051200-add-user-roles-column";
import { addPitchProjectEthiopiaFields } from "./202610051200-add-pitch-project-ethiopia-fields";
import { removeUserProgramColumn } from "./202610071200-remove-user-program-column";
import { addInviteNameColumns } from "./202610081200-add-invite-name-columns";
import { removeProjectUsersIsMonitoringColumn } from "./202610081200-remove-project-users-is-monitoring-column";
import { dropRolePermissionTables } from "./202610141200-drop-role-permission-tables";
import { removeProjectUsersStatusColumn } from "./202610151200-remove-project-users-status-column";
import { updateNotifications } from "./202610201200-update-notifications";
import { addNotificationsUuid } from "./202610221200-add-notifications-uuid";
import { extendSitePolygonSiteScopedQueryIndex } from "./202610221200-extend-site-polygon-site-scoped-query-index";
import { createApiKeys } from "./202610231200-create-api-keys";
import { removeUserApiKeyColumn } from "./202610281200-remove-user-api-key-column";
import { addPitchIncomeGeneratingActivities } from "./202611031200-add-pitch-income-generating-activities";
import { renameOrganisationUserToJoinRequests } from "./202610281200-rename-organisation-user-to-join-requests";
import { widenFrameworkKeyColumns } from "./202611041200-widen-framework-key-columns";
import { addOrganisationAnswers } from "./202611121200-add-organisation-answers";
import { makeRsTreeCountCountsNullable } from "./202611131200-make-rs-tree-count-counts-nullable";
import { addRsTreeCountProjectPhase } from "./202612141200-add-rs-tree-count-project-phase";
import { cleanUpAuditStatuses } from "./202612181200-clean-up-audit-statuses";
import { removeFinancialIndicatorExchangeRate } from "./202612241200-remove-financial-indicator-exchange-rate";

export const migrations: RunnableMigration<QueryInterface>[] = [
  removeOrgConsortium,
  unifyMonetaryDecimal152,
  revertProjectBudgetColumnsProdTypes,
  makeAssortedColumnsNullable,
  tm3300ProjectPolygonHandoff,
  removeUnusedColumns,
  dropUnusedTables,
  convertProjectCohortToSingleSelect,
  addAuditStatusReadColumn,
  addProjectSummaryColumn,
  addSitePolygonSubmissionCycle,
  removeDbTriggers,
  addSitePolygonSiteScopedQueryIndex,
  addProjectQaStatusColumns,
  removeFormDeadline,
  addAboutSectionTables,
  updateV2DisturbancesMonetaryDamageField,
  addCurrencyColumn,
  addFundoFloraProjectReportBioeconomyFields,
  convertSitePolygonSubmissionCycleToSingleSelect,
  updateHaritBharatFundReadMoreUrl,
  updateProjectQaStatusNullable,
  addAboutSectionTextFields,
  addLinkTitleTextField,
  addPolygonGeometryActiveDeletedViews,
  addDisturbanceReportFormUuidToFrameworks,
  requireAboutSectionText,
  removeI18nFieldIdColumns,
  addPolygonAttributeTables,
  nullUpdateRequestStatusDefault,
  convertBioeconomyProductColumnsToText,
  updateTasks,
  addOrderToPolygonAttributeDefinitions,
  removeIsRequiredFromPolygonAttributeDefinitions,
  addIsArchivedToProjectsSitesNurseries,
  convertDueAtToDate,
  addPolygonGeometryApprovedView,
  addBeneficiariesTrainingTotalColumn,
  createUserTasks,
  assignFundoFloraCohort2,
  convertDeadlineAtToDate,
  removeApprovedAtColumns,
  convertDatetimeToTimestamp,
  createRsTreeCount,
  makeRsTreeCountAdjNullable,
  addCriteriaSiteLookupIndexes,
  createStakeholders,
  addUserRolesColumn,
  addPitchProjectEthiopiaFields,
  removeUserProgramColumn,
  addInviteNameColumns,
  removeProjectUsersIsMonitoringColumn,
  dropRolePermissionTables,
  removeProjectUsersStatusColumn,
  updateNotifications,
  addNotificationsUuid,
  extendSitePolygonSiteScopedQueryIndex,
  createApiKeys,
  removeUserApiKeyColumn,
  addPitchIncomeGeneratingActivities,
  renameOrganisationUserToJoinRequests,
  widenFrameworkKeyColumns,
  addOrganisationAnswers,
  makeRsTreeCountCountsNullable,
  addRsTreeCountProjectPhase,
  cleanUpAuditStatuses,
  removeFinancialIndicatorExchangeRate
];
