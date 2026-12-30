import { RelationResourceCollector } from "./index";
import {
  FinancialIndicator,
  FinancialReport,
  Organisation,
  ProjectReport
} from "@terramatch-microservices/database/entities";
import {
  FinancialIndicatorFactory,
  FinancialReportFactory,
  MediaFactory,
  OrganisationFactory
} from "@terramatch-microservices/database/factories";
import { EmbeddedFinancialIndicatorDto } from "../../dto/financial-indicator.dto";
import { EmbeddedMediaDto } from "../../dto/media.dto";
import { orderBy } from "lodash";
import { faker } from "@faker-js/faker";
import { CollectorTestHarness, getRelation } from "../../util/testing";
import { Media } from "@terramatch-microservices/database/entities";

describe("FinancialIndicatorCollector", () => {
  let harness: CollectorTestHarness;
  let collector: RelationResourceCollector;

  beforeEach(() => {
    harness = new CollectorTestHarness();
    collector = harness.collector.financialIndicators;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("collect", () => {
    it("throws if both an org and a financial report is provided in a single collection", async () => {
      await expect(
        collector.collect({}, { organisations: new Organisation(), financialReports: new FinancialReport() }, {})
      ).rejects.toThrow("Only one of financialReports or organisations can be set for financialIndicators.");
    });

    it("collects from organisation", async () => {
      collector.addField(getRelation("org-financial-indicators-financial-collection"), "organisations", "one");

      const org = await OrganisationFactory.create({ finStartMonth: 12, currency: "EUR" });
      const indicators = await FinancialIndicatorFactory.org(org).createMany(3);
      await Promise.all(indicators.map(indicator => indicator.reload()));
      await harness.expectAnswers(
        { organisations: org },
        {
          one: orderBy(indicators, "id").map(
            indicator =>
              new EmbeddedFinancialIndicatorDto(indicator, {
                startMonth: org.finStartMonth,
                currency: org.currency,
                documentation: []
              })
          )
        }
      );
    });

    it("collections from financial report", async () => {
      collector.addField(getRelation("fin-rep-financial-indicators-financial-collection"), "financialReports", "one");

      const org = await OrganisationFactory.create({ finStartMonth: 12, currency: "EUR" });
      const report = await FinancialReportFactory.org(org).create({ finStartMonth: 11, currency: "USD" });
      await FinancialReportFactory.org(org).create();
      const indicators = orderBy(await FinancialIndicatorFactory.report(report).createMany(3), "id");
      await Promise.all(indicators.map(indicator => indicator.reload()));
      const media = await Promise.all(
        indicators.map(indicator =>
          MediaFactory.financialIndicator(indicator).create({ collectionName: "documentation" })
        )
      );
      harness.mediaService.embeddedMediaDto.mockImplementation(
        (documentationMedia: Media) => new EmbeddedMediaDto(documentationMedia, { url: "", thumbUrl: "" })
      );
      await harness.expectAnswers(
        { financialReports: report },
        {
          one: indicators.map(
            (indicator, index) =>
              new EmbeddedFinancialIndicatorDto(indicator, {
                startMonth: report.finStartMonth,
                currency: report.currency,
                documentation: [expect.objectContaining({ uuid: media[index].uuid })]
              })
          )
        }
      );
    });
  });

  describe("sync", () => {
    it("throws if the model is neither and org nor a financial report", async () => {
      await expect(
        collector.syncRelation(
          new ProjectReport(),
          getRelation("org-financial-indicators-financial-collection"),
          [],
          false
        )
      ).rejects.toThrow("Only orgs and financialReports are supported for financialIndicators");
    });

    describe("orgs", () => {
      it("removes all indicators with an empty answer", async () => {
        const org = await OrganisationFactory.create();
        const indicators = await FinancialIndicatorFactory.org(org).createMany(2);
        await collector.syncRelation(org, getRelation("org-financial-indicators-financial-collection"), [], false);
        await Promise.all(indicators.map(indicator => indicator.reload({ paranoid: false })));
        expect(indicators[0].deletedAt).not.toBeNull();
        expect(indicators[1].deletedAt).not.toBeNull();
      });

      it("updates and creates indicators", async () => {
        const org = await OrganisationFactory.create({ finStartMonth: 12, currency: "EUR" });
        const indicators = await FinancialIndicatorFactory.org(org).createMany(2);
        const description1 = faker.lorem.sentence();
        const description2 = faker.lorem.sentence();
        await collector.syncRelation(
          org,
          getRelation("org-financial-indicators-financial-collection"),
          [
            {
              uuid: indicators[0].uuid,
              amount: 100,
              year: 2020,
              description: description1,
              startMonth: 11,
              currency: "USD"
            },
            { amount: 50, year: 2021, description: description2, startMonth: 11, currency: "USD" }
          ],
          false
        );
        await Promise.all(indicators.map(indicator => indicator.reload({ paranoid: false })));
        await org.reload();
        const allIndicators = await FinancialIndicator.organisation(org.id).findAll();

        expect(indicators[1].deletedAt).not.toBeNull();
        expect(indicators[0]).toMatchObject({ amount: 100, year: 2020, description: description1 });
        expect(allIndicators.length).toBe(2);
        expect(allIndicators.find(({ description }) => description === description2)).toMatchObject({
          amount: 50,
          year: 2021
        });
        expect(org.finStartMonth).toBe(11);
        expect(org.currency).toBe("USD");
      });
    });

    describe("financialReports", () => {
      it("removes all indicators with an empty answer", async () => {
        const org = await OrganisationFactory.create();
        const report = await FinancialReportFactory.org(org).create();
        const indicators = await FinancialIndicatorFactory.report(report).createMany(2);
        await collector.syncRelation(
          report,
          getRelation("fin-rep-financial-indicators-financial-collection"),
          [],
          false
        );
        await Promise.all(indicators.map(indicator => indicator.reload({ paranoid: false })));
        expect(indicators[0].deletedAt).not.toBeNull();
        expect(indicators[1].deletedAt).not.toBeNull();
      });

      it("updates and creates indicators", async () => {
        const org = await OrganisationFactory.create({ finStartMonth: 12, currency: "EUR" });
        const orgIndicators = await FinancialIndicatorFactory.org(org).createMany(2);
        const report = await FinancialReportFactory.org(org).create({ finStartMonth: 11, currency: "USD" });
        const reportIndicators = await FinancialIndicatorFactory.report(report).createMany(2);
        const description1 = faker.lorem.sentence();
        const description2 = faker.lorem.sentence();
        await collector.syncRelation(
          report,
          getRelation("fin-rep-financial-indicators-financial-collection"),
          [
            {
              uuid: reportIndicators[0].uuid,
              amount: 100,
              year: 2020,
              description: description1,
              startMonth: 10,
              currency: "YEN"
            },
            { amount: 50, year: 2021, description: description2, startMonth: 11, currency: "USD" }
          ],
          false
        );
        await Promise.all(
          [...orgIndicators, ...reportIndicators].map(indicator => indicator.reload({ paranoid: false }))
        );
        await org.reload();
        await report.reload();
        const allIndicators = await FinancialIndicator.financialReport(report.id).findAll();

        expect(orgIndicators[0].deletedAt).toBeNull();
        expect(orgIndicators[1].deletedAt).toBeNull();
        expect(reportIndicators[1].deletedAt).not.toBeNull();
        expect(reportIndicators[0]).toMatchObject({ amount: 100, year: 2020, description: description1 });
        expect(allIndicators.length).toBe(2);
        expect(allIndicators.find(({ description }) => description === description2)).toMatchObject({
          amount: 50,
          year: 2021
        });
        expect(org.finStartMonth).toBe(12);
        expect(org.currency).toBe("EUR");
        expect(report.finStartMonth).toBe(10);
        expect(report.currency).toBe("YEN");
      });

      it("stores standalone revenue without expenses or profit", async () => {
        const org = await OrganisationFactory.create();
        const report = await FinancialReportFactory.org(org).create();
        await collector.syncRelation(
          report,
          getRelation("fin-rep-financial-indicators-financial-collection"),
          [
            { collection: "revenue", amount: 1000, year: 2024, startMonth: 1, currency: "USD" },
            { collection: "revenue", amount: 1500, year: 2025, startMonth: 1, currency: "USD" }
          ],
          false
        );

        const indicators = await FinancialIndicator.financialReport(report.id).findAll({ order: [["year", "ASC"]] });
        expect(indicators.map(({ collection, amount, year }) => ({ collection, amount, year }))).toEqual([
          { collection: "revenue", amount: 1000, year: 2024 },
          { collection: "revenue", amount: 1500, year: 2025 }
        ]);
      });
    });
  });

  describe("per-question collections", () => {
    it("collects only the collections each question owns", async () => {
      collector.addField(getRelation("org-financial-indicators-profit-analysis"), "organisations", "profit");
      collector.addField(getRelation("org-financial-indicators-budget-analysis"), "organisations", "budget");

      const org = await OrganisationFactory.create();
      const revenue = await FinancialIndicatorFactory.org(org).create({ collection: "revenue" });
      const budget = await FinancialIndicatorFactory.org(org).create({ collection: "budget" });
      await FinancialIndicatorFactory.org(org).create({ collection: "current-ratio" });

      const answers: Record<string, { uuid: string }[]> = {};
      await harness.collector.collect(answers, { organisations: org });
      expect(answers.profit.map(({ uuid }) => uuid)).toEqual([revenue.uuid]);
      expect(answers.budget.map(({ uuid }) => uuid)).toEqual([budget.uuid]);
    });

    it("throws for a linked field with an unknown collection", () => {
      expect(() =>
        collector.addField(
          { ...getRelation("org-financial-indicators-budget-analysis"), collection: "unknown" },
          "organisations",
          "one"
        )
      ).toThrow("Invalid financial indicators collection: unknown");
    });

    it("only removes rows in the question's own collections", async () => {
      const org = await OrganisationFactory.create();
      const report = await FinancialReportFactory.org(org).create();
      const budget = await FinancialIndicatorFactory.report(report).create({ collection: "budget" });
      const ratio = await FinancialIndicatorFactory.report(report).create({ collection: "current-ratio" });

      await collector.syncRelation(report, getRelation("fin-rep-financial-indicators-budget-analysis"), [], false);

      await budget.reload({ paranoid: false });
      await ratio.reload({ paranoid: false });
      expect(budget.deletedAt).not.toBeNull();
      expect(ratio.deletedAt).toBeNull();
    });

    it("updates its own collections without overwriting other questions' data", async () => {
      const org = await OrganisationFactory.create();
      const report = await FinancialReportFactory.org(org).create();
      const revenue = await FinancialIndicatorFactory.report(report).create({ collection: "revenue", year: 2024 });
      const expenses = await FinancialIndicatorFactory.report(report).create({ collection: "expenses", year: 2024 });
      const budget = await FinancialIndicatorFactory.report(report).create({
        collection: "budget",
        year: 2024,
        amount: 50
      });

      await collector.syncRelation(
        report,
        getRelation("fin-rep-financial-indicators-profit-analysis"),
        [
          { uuid: revenue.uuid, collection: "revenue", amount: 300, year: 2024 },
          { collection: "profit", amount: 100, year: 2024 },
          { collection: "budget", amount: 999, year: 2024 }
        ],
        false
      );

      await Promise.all([revenue, expenses, budget].map(indicator => indicator.reload({ paranoid: false })));
      expect(revenue).toMatchObject({ amount: 300, deletedAt: null });
      expect(expenses.deletedAt).not.toBeNull();
      expect(budget).toMatchObject({ amount: 50, deletedAt: null });
      const indicators = await FinancialIndicator.financialReport(report.id).findAll();
      expect(indicators.map(({ collection }) => collection).sort()).toEqual(["budget", "profit", "revenue"]);
    });

    it("removes the question's rows when every answer has an invalid collection", async () => {
      const org = await OrganisationFactory.create();
      const exchangeRate = await FinancialIndicatorFactory.org(org).create({ collection: "exchange-rate" });
      const documentation = await FinancialIndicatorFactory.org(org).create({ collection: "description-documents" });

      await collector.syncRelation(
        org,
        getRelation("org-financial-indicators-exchange-rate"),
        [{ collection: "description-documents", year: 2024 }],
        false
      );

      await exchangeRate.reload({ paranoid: false });
      await documentation.reload({ paranoid: false });
      expect(exchangeRate.deletedAt).not.toBeNull();
      expect(documentation.deletedAt).toBeNull();
    });
  });
});
