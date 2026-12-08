import { ConfigService } from "@nestjs/config";
import { isReadReplicaService, SequelizeConfigService } from "./sequelize-config.service";

const createOptions = (env: Record<string, string>) =>
  new SequelizeConfigService(new ConfigService(env)).createSequelizeOptions();

describe("SequelizeConfigService", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe("isReadReplicaService", () => {
    it("is true for a listed service", () => {
      process.env["SERVICE"] = "unified-database-service";
      expect(isReadReplicaService()).toBe(true);
    });

    it("is false for a service that is not listed", () => {
      process.env["SERVICE"] = "entity-service";
      expect(isReadReplicaService()).toBe(false);
    });

    it("is false when no service is set", () => {
      delete process.env["SERVICE"];
      expect(isReadReplicaService()).toBe(false);
    });

    it("is false in a REPL for a listed service", () => {
      process.env["SERVICE"] = "unified-database-service";
      process.env["REPL"] = "true";
      expect(isReadReplicaService()).toBe(false);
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
