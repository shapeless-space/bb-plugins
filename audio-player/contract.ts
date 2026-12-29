import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const chunkSize = 384 * 1024;
export const contract = defineRpcContract({
  readAudio: {
    input: z.object({
      root: z.string().min(1),
      file: z.string().min(1).max(4096),
      offset: z.int().nonnegative(),
      length: z.int().min(0).max(chunkSize),
    }),
    output: z.object({
      size: z.number(),
      version: z.string(),
      data: z.string(),
    }),
  },
});
