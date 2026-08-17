import { z } from "zod";
import { UuidSchema } from "./common.js";

export const WABP_CONSOLE_CANONICAL_ORIGIN = "https://wabpconsole.topomare.de" as const;
export const OPERATOR_CONSOLE_APPLICATION_KEY = "operator-console" as const;
export const OPERATOR_CONSOLE_REQUIRED_PERMISSIONS = [
  "app.launch",
  "operator_console.full",
] as const;

export const OperatorConsoleOriginSchema = z.string().url().superRefine((value, context) => {
  const origin = new URL(value);
  if (
    origin.protocol !== "https:" ||
    origin.port ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    origin.origin !== value
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "operator-console origin must be an exact canonical HTTPS origin",
    });
  }
});

export const OperatorConsoleSessionV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    applicationKey: z.literal(OPERATOR_CONSOLE_APPLICATION_KEY),
    origin: OperatorConsoleOriginSchema,
    topomareUserId: UuidSchema,
    accountStatus: z.literal("ACTIVE"),
    permissions: z
      .object({
        launch: z.literal(true),
        full: z.literal(true),
      })
      .strict(),
  })
  .strict();
export type OperatorConsoleSessionV1 = z.infer<typeof OperatorConsoleSessionV1Schema>;
