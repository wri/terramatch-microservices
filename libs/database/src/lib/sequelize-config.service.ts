import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as Entities from "./entities";
import { SequelizeModuleOptions, SequelizeOptionsFactory } from "@nestjs/sequelize";
import { Model } from "sequelize-typescript";
import { getStateMachine, getStateMachineProperties } from "./util/model-column-state-machine";
import { isEmpty } from "lodash";
import { getWorker, SCHEDULED_EXPORTS_WORKER } from "./util/worker";

export const SEQUELIZE_GLOBAL_HOOKS = {
  afterSave: async function (model: Model) {
    // After any model saves, check if we have a state machine defined on one or more of its
    // columns, and if so, call afterSave on the state machine instance for the possible
    // processing of afterTransitionHooks. See StateMachineColumn decorator in
    // model-column-state-machine.ts
    for (const key of getStateMachineProperties(model)) {
      await getStateMachine(model, key)?.afterSave();
    }
  }
};

/**
 * Processes whose reads may be served by the read replica, identified by service and worker role
 * (no role for a service's API deployment). A process belongs here only if none of its work needs to
 * read data that was written moments earlier, because the replica lags behind the primary.
 */
const READ_REPLICA_PROCESSES: { service: string; worker?: string }[] = [
  { service: "unified-database-service" },
  { service: "entity-service", worker: SCHEDULED_EXPORTS_WORKER }
];

/**
 * True when this process is a deployment that reads from the replica whenever DB_READ_HOST is set.
 * A REPL always uses the primary: scripts and migrations often read what they just wrote.
 */
export const isReadReplicaProcess = () =>
  process.env["REPL"] !== "true" &&
  READ_REPLICA_PROCESSES.some(({ service, worker }) => service === process.env["SERVICE"] && worker === getWorker());

@Injectable()
export class SequelizeConfigService implements SequelizeOptionsFactory {
  constructor(protected readonly configService: ConfigService) {}

  createSequelizeOptions(): SequelizeModuleOptions {
    const logger = new Logger("Sequelize");
    const readHost = this.configService.get<string>("DB_READ_HOST");
    const useReadReplica = isReadReplicaProcess() && !isEmpty(readHost);
    if (useReadReplica) {
      logger.log(`Sending reads to the read replica at ${readHost}`);
    }

    return {
      dialect: "mariadb",
      dialectOptions: {
        supportBigNumbers: false,
        bigNumberStrings: false,
        decimalAsNumber: true,
        bigIntAsNumber: true,
        insertIdAsNumber: true
      },
      host: this.configService.get<string>("DB_HOST"),
      port: this.configService.get<number>("DB_PORT"),
      username: this.configService.get<string>("DB_USERNAME"),
      password: this.configService.get<string>("DB_PASSWORD"),
      database: this.configService.get<string>("DB_DATABASE"),
      // With replication, Sequelize sends SELECTs outside a transaction to the read pool and
      // everything else to the write pool. Both inherit the connection settings above, so the
      // replica only needs its host. Without it, this must be false (Sequelize's default), not
      // undefined: the first connection reads `replication.write`, which throws on undefined.
      replication: useReadReplica ? { read: [{ host: readHost }], write: {} } : false,
      synchronize: false,
      models: Object.values(Entities),
      hooks: SEQUELIZE_GLOBAL_HOOKS,
      logging: sql => logger.log(sql)
    };
  }
}
