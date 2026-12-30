import { emailCampaign, emailLink, trackBodyLinks } from "./email-tracking";
import { Injectable, InternalServerErrorException } from "@nestjs/common";
import * as nodemailer from "nodemailer";
import { ConfigService } from "@nestjs/config";
import { Dictionary, isString } from "lodash";
import { LocalizationService } from "../localization/localization.service";
import { User } from "@terramatch-microservices/database/entities";
import { TemplateService } from "../templates/template.service";
import { JwtService } from "@nestjs/jwt";
import { ValidLocale } from "@terramatch-microservices/database/constants/locale";

export type I18nEmailOptions = {
  i18nReplacements?: Dictionary<string>;
  additionalValues?: Dictionary<string>;
  body?: string;
};

const EMAIL_TEMPLATE = "libs/common/src/lib/views/default-email.hbs";

@Injectable()
export class EmailService {
  private transporter: nodemailer.Transporter;

  constructor(
    private readonly configService: ConfigService,
    private readonly localizationService: LocalizationService,
    private readonly templateService: TemplateService,
    readonly jwtService: JwtService
  ) {
    this.transporter = nodemailer.createTransport({
      host: this.configService.get<string>("MAIL_HOST"),
      port: this.configService.get<number>("MAIL_PORT"),
      secure: this.configService.get<number>("MAIL_PORT") === 465,
      auth: {
        user: this.configService.get<string>("MAIL_USERNAME"),
        pass: this.configService.get<string>("MAIL_PASSWORD")
      }
    });
  }

  get frontEndUrl(): string {
    return this.configService.get<string>("APP_FRONT_END") ?? "";
  }

  filterEntityEmailRecipients(recipients: User[]) {
    const entityDoNotEmailList = this.configService.get<string>("ENTITY_UPDATE_DO_NOT_EMAIL");
    if (entityDoNotEmailList == null || entityDoNotEmailList.length == 0) return recipients;

    const doNotEmail = entityDoNotEmailList.split(",");
    return recipients.filter(({ emailAddress }) => !doNotEmail.includes(emailAddress));
  }

  async sendI18nTemplateEmail(
    to: string | string[],
    locale: ValidLocale,
    i18nKeys: Dictionary<string>,
    { i18nReplacements, additionalValues }: I18nEmailOptions = {}
  ) {
    const { subject, body } = await this.renderI18nTemplateEmail(locale, i18nKeys, {
      i18nReplacements,
      additionalValues
    });
    await this.sendEmail(to, subject, body);
  }

  async sendEmail(to: string | string[], subject: string, body: string) {
    const headers = {} as { [p: string]: string | string[] | { prepared: boolean; value: string } };
    const mailOptions: nodemailer.SendMailOptions = {
      from: this.configService.get<string>("MAIL_FROM_ADDRESS"),
      to,
      subject,
      html: body,
      headers
    };

    const mailRecipients = (this.configService.get<string>("MAIL_RECIPIENTS") ?? "").split(",");
    if (mailRecipients[0] !== "") {
      // This will likely expand to include multiple to / cc / bcc addresses, so preparing for that now
      // with a more complex structure than a simple string
      headers["X-Original-Recipients"] = { prepared: true, value: JSON.stringify({ to }) };

      mailOptions.to = mailRecipients;
    }

    await this.transporter.sendMail(mailOptions);
  }

  private async renderI18nTemplateEmail(
    locale: ValidLocale,
    i18nKeys: Dictionary<string>,
    { i18nReplacements, additionalValues, body }: I18nEmailOptions = {}
  ) {
    if (!this.hasSubject(i18nKeys)) throw new InternalServerErrorException("Email subject is required");

    const campaign = emailCampaign(i18nKeys.body ?? i18nKeys.subject ?? i18nKeys.subjectKey);
    const replacements = { ...i18nReplacements };
    for (const key of ["{callbackUrl}", "{reportUrl}"]) {
      if (replacements[key] != null) replacements[key] = emailLink(replacements[key], this.frontEndUrl, campaign);
    }

    const subjectKey = this.getPropertyKey("subject", i18nKeys);
    const titleKey = this.getPropertyKey("title", i18nKeys);
    const ctaKey = this.getPropertyKey("cta", i18nKeys);

    const {
      [subjectKey]: subject,
      [titleKey]: title,
      [ctaKey]: cta,
      ...translated
    } = await this.localizationService.translateKeys(i18nKeys, locale, replacements);

    const data: Dictionary<string | null | undefined | number> = {
      appFrontEnd: this.frontEndUrl,
      invite: null,
      monitoring: null,
      year: new Date().getFullYear(),
      ...translated,
      title,
      cta,
      ...(additionalValues ?? {})
    };
    if (isString(data["body"])) {
      data["body"] = trackBodyLinks(data["body"], this.frontEndUrl, campaign);
    }
    if (isString(data["link"])) {
      data["link"] = emailLink(data["link"], this.frontEndUrl, campaign);
    }

    body ??= this.templateService.render(EMAIL_TEMPLATE, data);
    return { subject, body };
  }

  private hasSubject(i18nKeys: Dictionary<string>) {
    return i18nKeys["subject"] != null || i18nKeys["subjectKey"] != null;
  }

  private getPropertyKey(property: string, i18nKeys: Dictionary<string>) {
    return i18nKeys[property] == null ? `${property}Key` : property;
  }
}
