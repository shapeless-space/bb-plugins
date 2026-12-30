import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const codexCompleteInputSchema = z
  .object({
    prompt: z.string().min(1),
    model: z.string().trim().optional(),
    reasoningLevel: z.string().trim().optional(),
    serviceTier: z.string().trim().optional(),
  })
  .strict();

export const codexCompleteOutputSchema = z
  .object({
    output: z.string(),
    /** Why the lean request failed, when a full one had to answer instead. */
    leanError: z.string().optional(),
  })
  .strict();

export const hostContract = defineRpcContract({
  completeCodex: {
    input: codexCompleteInputSchema,
    output: codexCompleteOutputSchema,
  },
});

export type CodexCompleteInput = z.infer<typeof codexCompleteInputSchema>;
export type CodexCompleteOutput = z.infer<typeof codexCompleteOutputSchema>;
