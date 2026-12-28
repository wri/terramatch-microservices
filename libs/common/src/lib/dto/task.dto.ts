import { populateDto } from "./json-api-attributes";
import { ApiProperty } from "@nestjs/swagger";
import { JsonApiDto } from "../decorators";
import { Task } from "@terramatch-microservices/database/entities";
import { HybridSupportDto, HybridSupportProps } from "./hybrid-support.dto";

@JsonApiDto({ type: "tasks" })
export class TaskLightDto extends HybridSupportDto {
  constructor(task?: Task, props?: HybridSupportProps<TaskLightDto, Task>) {
    super();
    if (task != null && props != null) {
      populateDto<TaskLightDto, Task>(this, task, { lightResource: true, ...props });
    }
  }

  @ApiProperty()
  uuid: string;

  @ApiProperty()
  projectUuid: string;

  @ApiProperty()
  projectName: string;

  @ApiProperty()
  organisationName: string;

  @ApiProperty()
  frameworkKey: string;

  @ApiProperty()
  status: string;

  @ApiProperty()
  dueAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({
    description:
      "The number of project, site and nursery reports in this task that need action from the project developer: due, draft or information required, or approved with an information required change request."
  })
  needsActionCount: number;
}

export class TaskFullDto extends TaskLightDto {
  constructor(task: Task, props: HybridSupportProps<TaskFullDto, Task>) {
    super();
    populateDto<TaskFullDto, Task>(this, task, { lightResource: false, ...props });
  }

  @ApiProperty()
  treesPlantedCount: number;
}
