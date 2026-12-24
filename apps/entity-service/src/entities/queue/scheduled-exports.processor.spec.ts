import { Test } from "@nestjs/testing";
import { createMock, DeepMocked } from "@golevelup/ts-jest";
import { Job } from "bullmq";
import { faker } from "@faker-js/faker";
import { FundingProgrammeFactory } from "@terramatch-microservices/database/factories";
import { SavedExport } from "@terramatch-microservices/database/entities";
import {
  GENERATE_APPLICATION_EXPORT,
  GENERATE_FRAMEWORK_ENTITY_EXPORT
} from "@terramatch-microservices/common/export/scheduled-exports";
import { ScheduledExportsProcessor } from "./scheduled-exports.processor";
import { EntitiesService } from "../entities.service";
import { FormsService } from "../../forms/forms.service";
import { ProjectProcessor } from "../processors";

describe("ScheduledExportsProcessor", () => {
  let processor: ScheduledExportsProcessor;
  let entitiesService: DeepMocked<EntitiesService>;
  let formsService: DeepMocked<FormsService>;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        ScheduledExportsProcessor,
        { provide: EntitiesService, useValue: (entitiesService = createMock<EntitiesService>()) },
        { provide: FormsService, useValue: (formsService = createMock<FormsService>()) }
      ]
    }).compile();

    processor = await module.resolve(ScheduledExportsProcessor);
  });

  describe("process", () => {
    it("throws if the event is unrecognized", async () => {
      await expect(processor.process({ name: "unrecognized", data: { foo: "bar" } } as Job)).rejects.toThrow(
        'Received unknown job unrecognized with data {"foo":"bar"} in scheduledExports queue'
      );
    });
  });

  describe("generateFrameworkEntityExport", () => {
    it("throws if the framework key or entity type is missing", async () => {
      await expect(
        processor.process({
          name: GENERATE_FRAMEWORK_ENTITY_EXPORT,
          data: { frameworkKey: "terrafund-non-profits" }
        } as Job)
      ).rejects.toThrow('Invalid frameworkKey or entityType: {"frameworkKey":"terrafund-non-profits"}');

      await expect(
        processor.process({ name: GENERATE_FRAMEWORK_ENTITY_EXPORT, data: { entityType: "projects" } } as Job)
      ).rejects.toThrow('Invalid frameworkKey or entityType: {"entityType":"projects"}');
    });

    it("calls exportAll on the processor", async () => {
      const exportAll = jest.fn();
      entitiesService.createEntityProcessor.mockReturnValue({ exportAll } as unknown as ProjectProcessor);
      await processor.process({
        name: GENERATE_FRAMEWORK_ENTITY_EXPORT,
        data: { frameworkKey: "terrafund-non-profits", entityType: "projects" }
      } as Job);
      expect(entitiesService.createEntityProcessor).toHaveBeenCalledWith("projects");
      expect(exportAll).toHaveBeenCalledWith({ frameworkKey: "terrafund-non-profits" });
    });
  });

  describe("generateApplicationExport", () => {
    it("throws if the funding programme id is missing", async () => {
      await expect(processor.process({ name: GENERATE_APPLICATION_EXPORT, data: {} } as Job)).rejects.toThrow(
        "Invalid fundingProgrammeId: {}"
      );
    });

    it("throws if the funding programme is not found", async () => {
      await expect(
        processor.process({ name: GENERATE_APPLICATION_EXPORT, data: { fundingProgrammeId: -1 } } as Job)
      ).rejects.toThrow("Funding programme not found: -1");
    });

    it("calls the service and records a saved export", async () => {
      const fp = await FundingProgrammeFactory.create();
      const name = `${faker.lorem.slug()}.csv`;
      formsService.exportApplications.mockResolvedValue(name);
      await processor.process({ name: GENERATE_APPLICATION_EXPORT, data: { fundingProgrammeId: fp.id } } as Job);
      expect(formsService.exportApplications).toHaveBeenCalledWith(expect.objectContaining({ id: fp.id }));
      const latest = await SavedExport.findOne({ order: [["id", "DESC"]] });
      expect(latest?.name).toBe(name);
      expect(latest?.fundingProgrammeId).toBe(fp.id);
    });
  });
});
