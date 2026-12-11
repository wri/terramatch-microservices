import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { ResetPasswordDto } from "../../auth/dto/reset-password.dto";

describe("IsValidPassword", () => {
  const validatePassword = (newPassword: unknown) => validate(plainToInstance(ResetPasswordDto, { newPassword }));

  it("accepts a password that meets the requirements", async () => {
    expect(await validatePassword("Valid-pass1")).toHaveLength(0);
  });

  it.each([
    ["too short", "Short1"],
    ["missing uppercase", "alllowercase1"],
    ["missing lowercase", "ALLUPPERCASE1"],
    ["missing number", "NoNumbersHere"],
    ["not a string", 12345678],
    ["missing", undefined]
  ])("rejects a password that is %s", async (_, password) => {
    expect(await validatePassword(password)).not.toHaveLength(0);
  });
});
