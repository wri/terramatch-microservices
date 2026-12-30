import { Project, User } from "@terramatch-microservices/database/entities";
import { TERRAFUND_NON_PROFITS } from "@terramatch-microservices/database/constants";
import { emailCampaign, emailLink, trackBodyLinks } from "./email-tracking";
import { TerrafundSiteAndNurseryReminderEmail } from "./terrafund-site-and-nursery-reminder.email";
import { Test } from "@nestjs/testing";
import { EmailService } from "./email.service";
import { createMock, DeepMocked } from "@golevelup/ts-jest";
import { ConfigService } from "@nestjs/config";
import * as nodemailer from "nodemailer";
import { LocalizationService } from "../localization/localization.service";
import { UserFactory } from "@terramatch-microservices/database/factories";
import { TemplateService } from "../templates/template.service";
import { JwtService } from "@nestjs/jwt";

jest.mock("nodemailer");

describe("EmailService", () => {
  let service: EmailService;
  let configService: DeepMocked<ConfigService>;
  let transporter: nodemailer.Transporter;
  let localizationService: DeepMocked<LocalizationService>;
  let templateService: DeepMocked<TemplateService>;

  beforeEach(async () => {
    // @ts-expect-error mock compiler confusion
    nodemailer.createTransport.mockReturnValue({ sendMail: jest.fn() });

    const module = await Test.createTestingModule({
      providers: [
        EmailService,
        { provide: ConfigService, useValue: (configService = createMock<ConfigService>()) },
        { provide: LocalizationService, useValue: (localizationService = createMock<LocalizationService>()) },
        { provide: TemplateService, useValue: (templateService = createMock<TemplateService>()) },
        { provide: JwtService, useValue: createMock<JwtService>() }
      ]
    }).compile();

    service = module.get(EmailService);
    transporter = (service as unknown as { transporter: nodemailer.Transporter }).transporter;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
  });

  it("sends email", async () => {
    configService.get.mockImplementation((envName: string) => {
      if (envName === "MAIL_FROM_ADDRESS") return "person@terramatch.org";
      if (envName === "MAIL_RECIPIENTS") return "";
      return "";
    });
    await service.sendEmail("foo@bar.com", "Subject", "Body");
    expect(transporter.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "person@terramatch.org",
        to: "foo@bar.com",
        subject: "Subject",
        html: "Body"
      })
    );
  });

  it("changes the to addresses based on MAIL_RECIPIENTS in env", async () => {
    configService.get.mockImplementation((envName: string) => {
      if (envName === "MAIL_FROM_ADDRESS") return "person@terramatch.org";
      if (envName === "MAIL_RECIPIENTS") return "person@wri.org";
      return "";
    });
    await service.sendEmail("foo@bar.com", "Subject", "Body");
    expect(transporter.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "person@terramatch.org",
        to: ["person@wri.org"],
        subject: "Subject",
        html: "Body",
        headers: {
          "X-Original-Recipients": { prepared: true, value: JSON.stringify({ to: "foo@bar.com" }) }
        }
      })
    );
  });

  it("filters email addresses based on ENTITY_UPDATE_DO_NOT_EMAIL in env", async () => {
    const u1 = await UserFactory.create();
    const u2 = await UserFactory.create();
    const u3 = await UserFactory.create();
    configService.get.mockImplementation((envName: string) => {
      if (envName === "ENTITY_UPDATE_DO_NOT_EMAIL") return `${u1.emailAddress},vader@empire.com`;
      return "";
    });

    const filtered = service.filterEntityEmailRecipients([u1, u2, u3]);
    expect(filtered.length).toBe(2);
    expect(filtered.map(({ id }) => id)).toEqual([u2, u3].map(({ id }) => id));
  });

  it("returns the list of users when there is no do not email list", async () => {
    const users = await UserFactory.createMany(3);
    configService.get.mockImplementation((envName: string) => {
      if (envName === "ENTITY_UPDATE_DO_NOT_EMAIL") return "";
      return "";
    });
    expect(service.filterEntityEmailRecipients(users)).toBe(users);
  });

  it("throws if the template subject key is not provided", async () => {
    await expect(service.sendI18nTemplateEmail("", "en-US", {})).rejects.toThrow("Email subject is required");
  });

  it("translates and renders template, then sends email", async () => {
    configService.get.mockImplementation((envName: string) => {
      if (envName === "MAIL_FROM_ADDRESS") return "person@terramatch.org";
      if (envName === "MAIL_RECIPIENTS") return "";
      return "";
    });

    const to = ["pd@wri.org", "monitoring-partner@wri.org"];
    const locale = "es-MX";
    const i18nKeys = { subject: "foo-email.subject", body: "foo-email.body" };
    const i18nReplacements = { "{thing}": "replacement" };
    const additionalValues = { link: "aclu.org" };
    await service.sendI18nTemplateEmail(to, locale, i18nKeys, {
      i18nReplacements,
      additionalValues
    });

    expect(localizationService.translateKeys).toHaveBeenCalledWith(i18nKeys, locale, i18nReplacements);
    expect(templateService.render).toHaveBeenCalled();
    expect(transporter.sendMail).toHaveBeenCalledWith(expect.objectContaining({ from: "person@terramatch.org", to }));
  });

  it("uses the reminder template key and the project UUID in the project overview link", async () => {
    configService.get.mockReturnValue("https://example.org");
    localizationService.translateKeys.mockResolvedValue({ subject: "Reminder" });
    jest.spyOn(User, "findAll").mockResolvedValue([User.build({ locale: "en-US", emailAddress: "test@example.org" })]);
    jest
      .spyOn(Project, "findOne")
      .mockResolvedValue(Project.build({ uuid: "sample-project", frameworkKey: TERRAFUND_NON_PROFITS }));
    await new TerrafundSiteAndNurseryReminderEmail({ projectIds: [123] }).send(service);
    expect(templateService.render).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        link: "https://example.org/project/sample-project?utm_source=terramatch&utm_medium=email&utm_campaign=terrafundSiteAndNurseryReminder"
      })
    );
  });

  it("tracks anchors embedded in localized HTML before rendering", async () => {
    configService.get.mockReturnValue("https://example.org");
    localizationService.translateKeys.mockResolvedValue({
      subject: "Recordatorio",
      body: '<a href="/project/test">Ir</a>'
    });
    await service.sendI18nTemplateEmail("test@example.org", "en-US", {
      subject: "terrafund-report-reminder.subject",
      body: "terrafund-report-reminder.body"
    });
    expect(templateService.render).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        body: '<a href="https://example.org/project/test?utm_source=terramatch&amp;utm_medium=email&amp;utm_campaign=terrafundReportReminder">Ir</a>'
      })
    );
  });

  it("tags inline reminders and verification independently", async () => {
    configService.get.mockReturnValue("https://example.org");
    localizationService.translateKeys.mockResolvedValue({ subject: "Reminder" });
    const report = "/organization/test?tab=financial_information";
    await service.sendI18nTemplateEmail(
      "test@example.org",
      "en-US",
      { subject: "financial-report-reminder.subject" },
      {
        i18nReplacements: { "{callbackUrl}": "/organisation/test", "{reportUrl}": report }
      }
    );
    const suffix = "utm_source=terramatch&utm_medium=email&utm_campaign=financialReportReminder";
    expect(localizationService.translateKeys).toHaveBeenCalledWith(expect.anything(), "en-US", {
      "{callbackUrl}": "https://example.org/organisation/test?" + suffix,
      "{reportUrl}": "https://example.org" + report + "&" + suffix
    });
    await service.sendI18nTemplateEmail(
      "test@example.org",
      "en-US",
      { subjectKey: "user-verification.subject" },
      {
        additionalValues: { link: "/verify?token=a%2Bb" }
      }
    );
    expect(templateService.render).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        link: "https://example.org/verify?token=a%2Bb&utm_source=terramatch&utm_medium=email&utm_campaign=userVerification"
      })
    );
  });
});

describe("emailLink", () => {
  const base = "https://example.org";
  it("keeps hash routes and replaces stale attribution once", () => {
    const url = emailLink("admin?utm_source=old&utm_campaign=old#/task/123/show", base, "taskDigest");
    expect(emailLink(url, base, "taskDigest")).toBe(url);
    const parsed = new URL(url);
    expect(parsed.pathname + parsed.hash).toBe("/admin#/task/123/show");
    expect(Array.from(parsed.searchParams.entries()).sort()).toEqual([
      ["utm_campaign", "taskDigest"],
      ["utm_medium", "email"],
      ["utm_source", "terramatch"]
    ]);
  });

  it.each(["https://example.org.other/path", "mailto:test@example.org", "//other.example/path"])(
    "leaves %s unchanged",
    link => {
      expect(emailLink(link, base, "projectInvite")).toBe(link);
    }
  );
});

describe("emailCampaign", () => {
  it.each([
    ["bulk-user-creation.subject", "bulkUserCreation"],
    ["bulk-user-creation.body", "bulkUserCreation"],
    ["terrafund-polygon-update.body", "terrafundPolygonUpdate"],
    ["project-manager-project.body", "projectManagerProject"],
    ["project-manager-site.body", "projectManagerSite"],
    ["project-manager-nursery.body", "projectManagerNursery"],
    ["entity-status-change.body-report-approved", "entityStatusChangeReportApproved"]
  ])("uses the template key %s", (key, campaign) => expect(emailCampaign(key)).toBe(campaign));
});

it("preserves HTML, external destinations, anchors and encoded query values", () => {
  const other =
    '<a href="#top">Top</a><a href="mailto:a@example.org">Mail</a><a href="https://example.org.other/">Other</a>';
  const html = other + "<A data-href='x' HREF='/verify?token=a%2Bb&amp;lang=es#ok'>Go</A><a href=/project>Project</a>";
  const result = trackBodyLinks(html, "https://example.org", "userVerification");
  expect(result).toContain(other);
  expect(result).toContain("token=a%2Bb&amp;lang=es&amp;utm_source=terramatch");
  expect(result).toContain('utm_campaign=userVerification#ok">Go');
  expect(result).toContain("https://example.org/project?utm_source=");
  expect(trackBodyLinks(result, "https://example.org", "userVerification")).toBe(result);
});
