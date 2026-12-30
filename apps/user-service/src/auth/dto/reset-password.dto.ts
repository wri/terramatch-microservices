import { ApiProperty } from "@nestjs/swagger";
import { IsValidPassword, PASSWORD_REQUIREMENTS } from "../../users/dto/is-valid-password.decorator";

export class ResetPasswordDto {
  @IsValidPassword()
  @ApiProperty({ description: `Must contain ${PASSWORD_REQUIREMENTS}.` })
  newPassword: string;
}
