import { z } from "zod";
import { MEMORY_MAX_CHARS } from "./memory-logic.js";

export const clickBehaviorSchema = z.enum(["send", "fill"]);

export type ClickBehavior = z.infer<typeof clickBehaviorSchema>;

export const suggestionStatusSchema = z.enum([
  "idle",
  "generating",
  "ready",
  "error",
]);

export type SuggestionStatus = z.infer<typeof suggestionStatusSchema>;

export const curatedModelOptionSchema = z
  .object({
    providerId: z.string(),
    providerName: z.string(),
    providerAvailable: z.boolean(),
    model: z.string(),
    displayName: z.string(),
    description: z.string(),
    reasoningLevel: z.string(),
    serviceTier: z.string().optional(),
    recommended: z.boolean().optional(),
  })
  .strict();

export type CuratedModelOption = z.infer<typeof curatedModelOptionSchema>;

export const pluginConfigStateSchema = z
  .object({
    enabled: z.boolean(),
    providerId: z.string(),
    model: z.string(),
    reasoningLevel: z.string(),
    serviceTier: z.string(),
    suggestionCount: z.number().int(),
    clickBehavior: clickBehaviorSchema,
    maxContextMessages: z.number().int(),
    curatedModels: z.array(curatedModelOptionSchema),
  })
  .strict();

export type PluginConfigState = z.infer<typeof pluginConfigStateSchema>;

export const threadSuggestionsSchema = z
  .object({
    threadId: z.string(),
    status: suggestionStatusSchema,
    suggestions: z.array(z.string()),
    generatedAt: z.number().nullable(),
    providerId: z.string().nullable(),
    model: z.string().nullable(),
    error: z.string().nullable(),
    clickBehavior: clickBehaviorSchema,
    enabled: z.boolean(),
  })
  .strict();

export type ThreadSuggestions = z.infer<typeof threadSuggestionsSchema>;

export const storedThreadSuggestionsSchema = z
  .object({
    threadId: z.string(),
    status: suggestionStatusSchema,
    suggestions: z.array(z.string()),
    generatedAt: z.number().nullable(),
    providerId: z.string().nullable(),
    model: z.string().nullable(),
    error: z.string().nullable(),
  })
  .strict();

export type StoredThreadSuggestions = z.infer<
  typeof storedThreadSuggestionsSchema
>;

export const storedModelSelectionSchema = z
  .object({
    providerId: z.string(),
    model: z.string(),
    reasoningLevel: z.string(),
    serviceTier: z.string(),
  })
  .strict();

export type StoredModelSelection = z.infer<typeof storedModelSelectionSchema>;

// Not strict: a field that a later version adds or drops must not lose the text.
export const storedMemorySchema = z.object({
  text: z.string(),
  /** How many replies the text was learned from. */
  replies: z.number().int(),
  /** Lines the user wrote. Updates keep them and rebuild the rest. */
  userLines: z.array(z.string()).default([]),
  /** When the user last cleared the memory. Older replies stay forgotten. */
  learnFrom: z.number().default(0),
  /** Send time of the newest reply already learned from. */
  coveredThrough: z.number(),
  updatedAt: z.number().nullable(),
  /** Send time of the newest reply when an update last failed, or 0. */
  failedThrough: z.number().default(0),
  error: z.string().nullable(),
});

export type StoredMemory = z.infer<typeof storedMemorySchema>;

export const acceptedSuggestionsSchema = z.array(
  z.object({
    threadId: z.string(),
    text: z.string(),
    acceptedAt: z.number(),
  }),
);

export const memoryTextSchema = z.string().trim().min(1).max(MEMORY_MAX_CHARS);

export const projectMemorySchema = z
  .object({
    projectId: z.string(),
    projectName: z.string(),
    text: z.string(),
    replies: z.number().int(),
    updatedAt: z.number().nullable(),
    error: z.string().nullable(),
    updating: z.boolean(),
  })
  .strict();

export type ProjectMemory = z.infer<typeof projectMemorySchema>;

export const memoryStateSchema = z
  .object({
    enabled: z.boolean(),
    projects: z.array(projectMemorySchema),
  })
  .strict();

export type MemoryState = z.infer<typeof memoryStateSchema>;

export const memoryUpdateResultSchema = z
  .object({ updated: z.boolean() })
  .strict();

export const dismissResultSchema = z
  .object({
    ok: z.literal(true),
  })
  .strict();
