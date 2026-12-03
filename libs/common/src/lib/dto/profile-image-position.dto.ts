import { ApiProperty } from "@nestjs/swagger";
import { IsIn, IsNumber, IsOptional } from "class-validator";

export const PROFILE_IMAGE_POSITION_UNITS = ["ratio"] as const;
export type ProfileImagePositionUnit = (typeof PROFILE_IMAGE_POSITION_UNITS)[number];

/**
 * Crop offset of a profile / cover image. With `unit: "ratio"`, x and y are fractions of the image
 * size. Without a unit, they are legacy pixel offsets measured on a 300px crop box.
 *
 * x / y are optional because some clients send an empty object when no crop has been set.
 */
export class ProfileImagePositionDto {
  @IsNumber()
  @IsOptional()
  @ApiProperty({ required: false, description: "Horizontal offset" })
  x?: number;

  @IsNumber()
  @IsOptional()
  @ApiProperty({ required: false, description: "Vertical offset" })
  y?: number;

  @IsIn(PROFILE_IMAGE_POSITION_UNITS)
  @IsOptional()
  @ApiProperty({
    required: false,
    enum: PROFILE_IMAGE_POSITION_UNITS,
    description: "Unit of x / y. Absent means legacy px on a 300px crop box."
  })
  unit?: ProfileImagePositionUnit;
}
