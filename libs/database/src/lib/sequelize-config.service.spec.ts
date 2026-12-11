import { ConfigService } from "@nestjs/config";
import { isReadReplicaProcess, SequelizeConfigService } from "./sequelize-config.service";
import { SCHEDULED_EXPORTS_WORKER } from "./util/worker";

const createOptions = (env: Record<string, string>) =>
  new SequelizeConfigService(new ConfigService(env)).createSequelizeOptions();

describe("SequelizeConfigService", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe("isReadReplicaProcess", () => {
    it("is true for a listed service", () => {
      process.env["SERVICE"] = "unified-database-service";
      expect(isReadReplicaProcess()).toBe(true);
    });

    it("is false for a service that is not listed", () => {
      process.env["SERVICE"] = "entity-service";
      expect(isReadReplicaProcess()).toBe(false);
    });

    it("is false when no service is set", () => {
      delete process.env["SERVICE"];
      expect(isReadReplicaProcess()).toBe(false);
    });

    it("is true for a listed worker", () => {
      process.env["SERVICE"] = "entity-service";
      process.env["WORKER"] = SCHEDULED_EXPORTS_WORKER;
      expect(isReadReplicaProcess()).toBe(true);
    });

    it("is false for the API deployment of a service with a listed worker", () => {
      process.env["SERVICE"] = "entity-service";
      delete process.env["WORKER"];
      expect(isReadReplicaProcess()).toBe(false);
    });

    it("is false for a worker that is not listed", () => {
      process.env["SERVICE"] = "unified-database-service";
      process.env["WORKER"] = SCHEDULED_EXPORTS_WORKER;
      expect(isReadReplicaProcess()).toBe(false);
    });

    it("is false in a REPL for a listed service", () => {
      process.env["SERVICE"] = "unified-database-service";
      process.env["REPL"] = "true";
      expect(isReadReplicaProcess()).toBe(false);
    });
  });

  describe("createSequelizeOptions", () => {
    it("sends reads to the replica for a listed service with a read host", () => {
      process.env["SERVICE"] = "unified-database-service";
      const options = createOptions({ DB_HOST: "primary", DB_READ_HOST: "replica" });
      expect(options.host).toBe("primary");
      expect(options.replication).toEqual({ read: [{ host: "replica" }], write: {} });
    });

    it("does not use a replica when no read host is configured", () => {
      process.env["SERVICE"] = "unified-database-service";
      expect(createOptions({ DB_HOST: "primary" }).replication).toBeUndefined();
      expect(createOptions({ DB_HOST: "primary", DB_READ_HOST: "" }).replication).toBeUndefined();
    });

    it("does not use a replica for a service that is not listed", () => {
      process.env["SERVICE"] = "entity-service";
      expect(createOptions({ DB_HOST: "primary", DB_READ_HOST: "replica" }).replication).toBeUndefined();
    });
  });
});
