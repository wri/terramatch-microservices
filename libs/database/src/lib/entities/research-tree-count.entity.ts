import {
  AllowNull,
  AutoIncrement,
  BelongsTo,
  Column,
  ForeignKey,
  Model,
  PrimaryKey,
  Table
} from "sequelize-typescript";
import { BIGINT, CreationOptional, InferAttributes, InferCreationAttributes, INTEGER, STRING } from "sequelize";
import { Project } from "./project.entity";
import { ProjectPhase, VerificationMethod } from "../constants/research-tree-count";

@Table({
  tableName: "rs_tree_count",
  underscored: true,
  paranoid: true,
  // @Index doesn't work with underscored column names
  indexes: [{ name: "rs_tree_count_project_id_index", fields: ["project_id"] }]
})
export class ResearchTreeCount extends Model<
  InferAttributes<ResearchTreeCount>,
  InferCreationAttributes<ResearchTreeCount>
> {
  @PrimaryKey
  @AutoIncrement
  @Column(BIGINT.UNSIGNED)
  declare id: CreationOptional<number>;

  @ForeignKey(() => Project)
  @Column(BIGINT.UNSIGNED)
  declare projectId: number;

  @BelongsTo(() => Project)
  declare project?: Project;

  @Column(STRING)
  declare verificationMethod: VerificationMethod;

  @AllowNull
  @Column(INTEGER)
  declare reportedCount: number | null;

  @AllowNull
  @Column(INTEGER)
  declare treeCountAdj: number | null;

  @AllowNull
  @Column(INTEGER)
  declare upperBounds: number | null;

  @AllowNull
  @Column(INTEGER)
  declare lowerBounds: number | null;

  @AllowNull
  @Column(STRING)
  declare projectPhase: ProjectPhase | null;
}
