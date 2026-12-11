import { applyDecorators } from "@nestjs/common";
import { IsString, Matches, MinLength } from "class-validator";

// Matches the password rules enforced by the FE signup and reset password forms.
const PASSWORD_MIN_LENGTH = 8;

export const PASSWORD_REQUIREMENTS = `at least ${PASSWORD_MIN_LENGTH} characters, including uppercase letters, lowercase letters and numbers`;

const PASSWORD_VALIDATION = { message: `password must contain ${PASSWORD_REQUIREMENTS}` };

export const IsValidPassword = () =>
  applyDecorators(
    IsString(),
    MinLength(PASSWORD_MIN_LENGTH, PASSWORD_VALIDATION),
    Matches(/[A-Z]/, PASSWORD_VALIDATION),
    Matches(/[a-z]/, PASSWORD_VALIDATION),
    Matches(/[0-9]/, PASSWORD_VALIDATION)
  );
