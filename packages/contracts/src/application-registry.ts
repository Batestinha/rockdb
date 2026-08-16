import { z } from "zod";

const ApplicationKeySchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[a-z0-9][a-z0-9._-]*$/u, "invalid application key");

const ApplicationLabelSchema = z
  .string()
  .min(1)
  .max(120)
  .refine((value) => value === value.trim(), "application label must not have outer whitespace");

const CanonicalApplicationOriginSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase();
  const loopback =
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]";

  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "application origin must use HTTPS except on a loopback development host",
    });
  }
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    value !== url.origin
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "application origin must be in exact canonical origin form",
    });
  }
});

export const ApplicationRegistryEntryV1Schema = z
  .object({
    key: ApplicationKeySchema,
    label: ApplicationLabelSchema,
    launchUrl: CanonicalApplicationOriginSchema.nullable(),
    enabled: z.boolean(),
    autoRedirectEligible: z.boolean(),
    sortOrder: z.number().int().min(-2_147_483_648).max(2_147_483_647),
  })
  .strict()
  .superRefine((application, context) => {
    if (application.autoRedirectEligible && (!application.enabled || !application.launchUrl)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["autoRedirectEligible"],
        message: "automatic redirect requires an enabled application with a launch origin",
      });
    }
  });
export type ApplicationRegistryEntryV1 = z.infer<
  typeof ApplicationRegistryEntryV1Schema
>;

export const ApplicationRegistryV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    applications: z.array(ApplicationRegistryEntryV1Schema).min(1).max(1_000),
  })
  .strict()
  .superRefine((registry, context) => {
    const keys = new Set<string>();
    registry.applications.forEach((application, index) => {
      if (keys.has(application.key)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["applications", index, "key"],
          message: "application keys must be unique in one registry",
        });
      }
      keys.add(application.key);
    });
  });
export type ApplicationRegistryV1 = z.infer<typeof ApplicationRegistryV1Schema>;

export const ApplicationRegistryReconciliationResultV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    registrySha256: z.string().regex(/^[a-f0-9]{64}$/u),
    changedApplicationKeys: z.array(ApplicationKeySchema),
    unchangedApplicationKeys: z.array(ApplicationKeySchema),
    auditEventId: z.string().regex(/^[1-9][0-9]*$/u),
  })
  .strict();
export type ApplicationRegistryReconciliationResultV1 = z.infer<
  typeof ApplicationRegistryReconciliationResultV1Schema
>;
