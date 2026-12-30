import * as Sentry from "@sentry/nestjs";
import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from "@nestjs/bullmq";
import { Job, Queue } from "bullmq";
import { EntitiesService } from "../entities.service";
import { isNumber } from "lodash";
import { InternalServerErrorException, NotImplementedException } from "@nestjs/common";
import { Application, FormSubmission, User } from "@terramatch-microservices/database/entities";
import { FormSubmissionFeedbackEmail } from "@terramatch-microservices/common/email/form-submission-feedback.email";
import { TMLogger } from "@terramatch-microservices/common/util/tm-logger";
import { UserContext } from "@terramatch-microservices/common/contexts/user.context";

export const CREATE_PROJECT_FOR_APPLICATION = "createProjectForApplication";

@Processor("entities")
export class EntitiesQueueProcessor extends WorkerHost {
  private readonly logger = new TMLogger(EntitiesQueueProcessor.name);

  constructor(
    private readonly entitiesService: EntitiesService,
    @InjectQueue("email") private readonly emailQueue: Queue
  ) {
    super();
  }

  @OnWorkerEvent("failed")
  /* istanbul ignore next */
  async onFailed(job: Job, error: Error) {
    this.logger.error("Job failed", error, job);
    await Sentry.flush(2000);
  }

  async process(job: Job) {
    const { name, data } = job;
    if (name === CREATE_PROJECT_FOR_APPLICATION) {
      const { applicationId, userId } = data;
      if (!isNumber(applicationId)) {
        throw new InternalServerErrorException(`Invalid applicationId: ${JSON.stringify(data)}`);
      }
      await this.runAsUser(userId, () => this.createProjectForApplication(applicationId));
    } else {
      throw new NotImplementedException(
        `Received unknown job ${name} with data ${JSON.stringify(data)} in entities queue.`
      );
    }
  }

  /** Runs the work as the user who triggered the job, so it is attributed to them (in audit statuses, for instance). */
  private async runAsUser(userId: unknown, work: () => Promise<void>) {
    if (!isNumber(userId)) return await work();

    const user = await User.findOne({ where: { id: userId }, attributes: ["roles", "locale"] });
    await new Promise<void>((resolve, reject) => {
      UserContext.use(userId, user?.permissions ?? [], user?.locale ?? "en-US", () => {
        work().then(resolve, reject);
      });
    });
  }

  private async createProjectForApplication(applicationId: number) {
    const application = await Application.findByPk(applicationId, {
      attributes: ["uuid"],
      include: [
        {
          association: "fundingProgramme",
          include: [{ association: "framework", attributes: ["slug", "projectFormUuid"] }]
        }
      ]
    });
    if (application == null) {
      throw new InternalServerErrorException(`Application not found for ID: ${applicationId}`);
    }
    if (application.fundingProgramme?.framework == null) {
      throw new InternalServerErrorException(
        `Application funding programme or framework not found for ID: ${applicationId}`
      );
    }
    const { slug, projectFormUuid } = application.fundingProgramme.framework;
    if (projectFormUuid == null) {
      throw new InternalServerErrorException(`Framework does not have a project form assigned: ${slug}`);
    }

    const submission = await FormSubmission.application(applicationId).findOne({
      order: [["id", "DESC"]],
      attributes: ["id"]
    });
    if (submission == null) {
      throw new InternalServerErrorException(`Application does not have a form submission: ${applicationId}`);
    }

    const project = await this.entitiesService
      .createEntityProcessor("projects")
      .create({ applicationUuid: application.uuid, formUuid: projectFormUuid });

    await new FormSubmissionFeedbackEmail({ submissionId: submission.id, projectUuid: project.uuid }).sendLater(
      this.emailQueue
    );
  }
}
