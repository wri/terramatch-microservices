import { createMock, DeepMocked } from "@golevelup/ts-jest";
import {
  FinancialReportFactory,
  NurseryReportFactory,
  OrganisationFactory,
  ProjectFactory,
  ProjectReportFactory,
  ProjectUserFactory,
  SiteReportFactory,
  TaskFactory,
  UserFactory
} from "@terramatch-microservices/database/factories";
import { TERRAFUND_NON_PROFITS } from "@terramatch-microservices/database/constants";
import { AdminFinancialReportReminderEmail } from "./admin-financial-report-reminder.email";
import { AdminReportReminderEmail } from "./admin-report-reminder.email";
import { EmailService } from "./email.service";
import { TerrafundReportReminderEmail } from "./terrafund-report-reminder.email";

const FRONT_END = "https://example.org";

describe("report reminder email links", () => {
  let emailService: DeepMocked<EmailService>;

  beforeEach(() => {
    emailService = createMock<EmailService>({ frontEndUrl: FRONT_END });
    emailService.filterEntityEmailRecipients.mockImplementation(users => users);
  });

  const sentOptions = () => {
    expect(emailService.sendI18nTemplateEmail).toHaveBeenCalledTimes(1);
    return emailService.sendI18nTemplateEmail.mock.calls[0][3];
  };

  const createProjectWithUser = async () => {
    const project = await ProjectFactory.create({ frameworkKey: TERRAFUND_NON_PROFITS });
    const user = await UserFactory.create({ locale: "en-US" });
    await ProjectUserFactory.create({ projectId: project.id, userId: user.id });
    return project;
  };

  it("links the TerraFund reminder to the project's reports tab, filtered by the UTC due month and year", async () => {
    const project = await createProjectWithUser();
    const dueAt = new Date("2027-01-31T00:00:00Z");
    await TaskFactory.create({ projectId: project.id, dueAt });

    await new TerrafundReportReminderEmail({ projectIds: [project.id], dueAt: dueAt.toISOString() }).send(emailService);

    expect(sentOptions()?.additionalValues?.link).toBe(`/project/${project.uuid}?tab=reports&dueMonth=1&dueYear=2027`);
  });

  it.each([
    ["projectReports", "project-report", ProjectReportFactory],
    ["siteReports", "site-report", SiteReportFactory],
    ["nurseryReports", "nursery-report", NurseryReportFactory]
  ] as const)("links the %s reminder to the report overview page", async (type, path, factory) => {
    const project = await createProjectWithUser();
    const task = await TaskFactory.create({ projectId: project.id });
    const parent = type === "projectReports" ? { projectId: project.id } : {};
    const report = await (factory as typeof ProjectReportFactory).create({ taskId: task.id, ...parent });

    await new AdminReportReminderEmail({ type, id: report.id, feedback: null }).send(emailService);

    expect(sentOptions()?.i18nReplacements?.["{callbackUrl}"]).toBe(`${FRONT_END}/reports/${path}/${report.uuid}`);
  });

  it("links the financial report reminder to the report overview page", async () => {
    const organisation = await OrganisationFactory.create();
    await UserFactory.create({ organisationId: organisation.id, locale: "en-US" });
    const report = await FinancialReportFactory.org(organisation).create();

    await new AdminFinancialReportReminderEmail({ type: "financialReports", id: report.id, feedback: null }).send(
      emailService
    );

    const link = `${FRONT_END}/reports/financial-report/${report.uuid}`;
    expect(sentOptions()?.additionalValues?.link).toBe(link);
    expect(sentOptions()?.i18nReplacements?.["{reportUrl}"]).toBe(link);
  });
});
