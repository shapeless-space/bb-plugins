import { z } from "zod";

export const originalActionSchema = z.enum(["archive", "delete"]);
export type OriginalThreadAction = z.infer<typeof originalActionSchema>;

export const verificationCheckSchema = z
  .object({
    name: z.string(),
    passed: z.boolean(),
    detail: z.string(),
  })
  .strict();
export type VerificationCheck = z.infer<typeof verificationCheckSchema>;

export const verificationGateSchema = z
  .object({
    gate: z.enum(["pre-move", "archive-integrity", "post-import"]),
    passed: z.boolean(),
    checks: z.array(verificationCheckSchema),
  })
  .strict();
export type VerificationGateReport = z.infer<typeof verificationGateSchema>;

export const moveThreadResultSchema = z
  .object({
    dryRun: z.boolean(),
    sourceThreadId: z.string(),
    targetThreadId: z.string(),
    sourceProjectId: z.string(),
    sourceProjectName: z.string(),
    targetProjectId: z.string(),
    targetProjectName: z.string(),
    targetEnvironmentId: z.string().nullable(),
    warnings: z.array(z.string()),
    originalAction: originalActionSchema,
    originalDispositionApplied: z.enum([
      "archived",
      "deleted",
      "failed",
      "dry-run",
    ]),
    eventCount: z.number().int().nonnegative(),
    attachmentCount: z.number().int().nonnegative(),
    verification: z.object({
      passed: z.boolean(),
      gates: z.array(verificationGateSchema),
    }),
  })
  .strict();
export type MoveThreadResult = z.infer<typeof moveThreadResultSchema>;

export const moveHistoryEntrySchema = z
  .object({
    id: z.string(),
    sourceThreadId: z.string(),
    targetThreadId: z.string(),
    sourceProjectId: z.string(),
    sourceProjectName: z.string(),
    targetProjectId: z.string(),
    targetProjectName: z.string(),
    originalAction: originalActionSchema,
    eventCount: z.number().int().nonnegative(),
    createdAt: z.number().int(),
  })
  .strict();
export type MoveHistoryEntry = z.infer<typeof moveHistoryEntrySchema>;

export const projectOptionSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    kind: z.string(),
  })
  .strict();
export type ProjectOption = z.infer<typeof projectOptionSchema>;
