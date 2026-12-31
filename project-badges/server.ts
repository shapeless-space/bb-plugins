import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { names } from "./model";
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const style = z.object({
  icon: z.enum(names).nullable(),
  color,
  threads: color.nullable(),
});
const id = z.string().min(1).max(160);
export const rpcContract = defineRpcContract({
  list: { input: z.null(), output: z.array(z.object({ id, style })) },
  save: { input: z.object({ id, style: style.nullable() }), output: z.null() },
});
export default function plugin(bb: BbPluginApi) {
  const kv = bb.storage.kv;
  const prefix = "project:";
  bb.rpc.register(rpcContract, {
    async list() {
      const keys = await kv.list(prefix);
      const rows = await Promise.all(
        keys.map(async (key) => {
          const parsed = style.safeParse(await kv.get(key));
          return parsed.success
            ? [{ id: key.slice(prefix.length), style: parsed.data }]
            : [];
        }),
      );
      return rows.flat();
    },
    async save({ id, style }) {
      if (style) await kv.set(prefix + id, style);
      else await kv.delete(prefix + id);
      bb.realtime.publish("styles-changed", { id });
      return null;
    },
  });
}
