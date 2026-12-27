import { z } from "zod";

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

export const dismissResultSchema = z
  .object({
    ok: z.literal(true),
  })
  .strict();
