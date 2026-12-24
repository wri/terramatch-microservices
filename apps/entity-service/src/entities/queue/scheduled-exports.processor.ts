import * as Sentry from "@sentry/nestjs";
import { OnWorkerEvent, Processor, WorkerHost } from "@nestjs/bullmq";
import { Job } from "bullmq";
import { InternalServerErrorException, NotImplementedException } from "@nestjs/common";
import { FundingProgramme, SavedExport } from "@terramatch-microservices/database/entities";
import { FrameworkKey } from "@terramatch-microservices/database/constants";
import { EntityType } from "@terramatch-microservices/database/constants/entities";
import { TMLogger } from "@terramatch-microservices/common/util/tm-logger";
import {
  ApplicationExportData,
  FrameworkEntityExportData,
  GENERATE_APPLICATION_EXPORT,
  GENERATE_FRAMEWORK_ENTITY_EXPORT,
  SCHEDULED_EXPORTS_QUEUE
} from "@terramatch-microservices/common/export/scheduled-exports";
import { EntitiesService } from "../entities.service";
import { FormsService } from "../../forms/forms.service";

/**
 * Only registered in the scheduled exports worker deployment, which reads from the read replica.
 */
@Processor(SCHEDULED_EXPORTS_QUEUE)
export class ScheduledExportsProcessor extends WorkerHost {
  private readonly logger = new TMLogger(ScheduledExportsProcessor.name);

  constructor(
    private readonly entitiesService: EntitiesService,
    private readonly formsService: FormsService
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
    if (name === GENERATE_FRAMEWORK_ENTITY_EXPORT) {
      const { frameworkKey, entityType } = data as FrameworkEntityExportData;
      if (frameworkKey == null || entityType == null) {
        throw new InternalServerErrorException(`Invalid frameworkKey or entityType: ${JSON.stringify(data)}`);
      }
      await this.generateEntityFrameworkExport(frameworkKey, entityType);
    } else if (name === GENERATE_APPLICATION_EXPORT) {
      const { fundingProgrammeId } = data as ApplicationExportData;
      if (fundingProgrammeId == null) {
        throw new InternalServerErrorException(`Invalid fundingProgrammeId: ${JSON.stringify(data)}`);
      }
      await this.generateApplicationExport(fundingProgrammeId);
    } else {
      throw new NotImplementedException(
        `Received unknown job ${name} with data ${JSON.stringify(data)} in ${SCHEDULED_EXPORTS_QUEUE} queue.`
      );
    }
  }

  private async generateEntityFrameworkExport(frameworkKey: FrameworkKey, entityType: EntityType) {
    const processor = this.entitiesService.createEntityProcessor(entityType);
    await processor.exportAll({ frameworkKey });
  }

  private async generateApplicationExport(fundingProgrammeId: number) {
    const fundingProgramme = await FundingProgramme.findByPk(fundingProgrammeId);
    if (fundingProgramme == null) {
      throw new InternalServerErrorException(`Funding programme not found: ${fundingProgrammeId}`);
    }
    const name = await this.formsService.exportApplications(fundingProgramme);
    await SavedExport.create({ name, fundingProgrammeId });
  }
}
