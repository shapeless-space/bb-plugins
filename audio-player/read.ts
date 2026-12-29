import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { audioType } from "./audio.ts";

export async function readAudio({
  root,
  file,
  offset,
  length,
}: {
  root: string;
  file: string;
  offset: number;
  length: number;
}) {
  const base = await realpath(root);
  const target = await realpath(resolve(root, file));
  const local = relative(base, target);
  if (
    !audioType(file) ||
    local.startsWith(".." + sep) ||
    !audioType(local) ||
    audioType(local) !== audioType(file)
  )
    throw new Error("Invalid audio path");
  const handle = await open(
    target,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat({ bigint: true });
    const size = Number(stat.size);
    if (!size || !Number.isSafeInteger(size) || !stat.isFile())
      throw new Error("Invalid audio file");
    const bytes = Buffer.alloc(length);
    const { bytesRead } = await handle.read(bytes, 0, length, offset);
    return {
      size,
      version: [stat.dev, stat.ino, size, stat.mtimeNs, stat.ctimeNs].join("-"),
      data: bytes.toString("base64", 0, bytesRead),
    };
  } finally {
    await handle.close();
  }
}
