import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { audioType, byteRange } from "./audio.ts";
import { chunkSize, contract } from "./contract.ts";

export default function audioPlayer(bb: BbPluginApi) {
  bb.agents.contributeInstructions(
    () =>
      'When sharing playable workspace audio in chat, include a standalone line like ::audio{file="exports/my mix.mp3"} for each track alongside the Markdown file link. Use the actual workspace-relative path with literal spaces. Prefer MP3 or M4A for phones.',
  );
  const host = bb.hosts.experimental_client({ contract });
  bb.http.route("GET", "/stream", async (c) => {
    const threadId = c.req.query("thread");
    const file = c.req.query("file") ?? "";
    const type = audioType(file);
    if (!type || !threadId || !/^thr_[\w-]+$/.test(threadId))
      return new Response(null, { status: 400 });
    const signal = c.req.raw.signal;
    try {
      const { environmentId } = await bb.sdk.threads.get({ threadId, signal });
      if (!environmentId) return new Response(null, { status: 404 });
      const { hostId, path: root } = await bb.sdk.environments.get({
        environmentId,
        signal,
      });
      if (!root) return new Response(null, { status: 404 });
      const read = (offset: number, length: number) =>
        host.call(
          "readAudio",
          { root, file, offset, length },
          { hostId, signal },
        );
      const { size, version } = await read(0, 0);
      if (c.req.query("info") === "1") {
        return Response.json(
          { version },
          { headers: { "Cache-Control": "private, no-store" } },
        );
      }
      // Native players issue independent requests when seeking. Require the
      // same revision on every request, even when the browser omits If-Range.
      if (c.req.query("version") !== version)
        return new Response(null, {
          status: 412,
          headers: { "Cache-Control": "no-store" },
        });
      const header = c.req.header("range");
      const range = byteRange(header, size);
      if (!range)
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": "bytes */" + size },
        });
      const { start, end } = range;
      let offset = start;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const chunk = await read(
            offset,
            Math.min(chunkSize, end - offset + 1),
          );
          if (!chunk.data || chunk.version !== version)
            throw new Error("Audio changed during playback");
          const bytes = Buffer.from(chunk.data, "base64");
          controller.enqueue(bytes);
          offset += bytes.length;
          if (offset > end) controller.close();
        },
      });
      const headers = new Headers({
        "Accept-Ranges": "bytes",
        "Content-Type": type,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Length": String(end - start + 1),
      });
      if (header) headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
      return new Response(body, { headers, status: header ? 206 : 200 });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}
