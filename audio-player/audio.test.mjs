import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { byteRange, audioType } from "./audio.ts";
import { linkedAudio } from "./links.ts";
import { readAudio } from "./read.ts";

test("local links preserve spaces, deduplicate and exclude external URLs", () => {
  assert.deepEqual(
    linkedAudio(
      "[A](mix%201.MP3) [B](<mix 1.MP3>) [C](file:///tmp/test.wav) [bad](%ZZ.wav) [web](https://example.com/sample.mp3)",
    ),
    ["mix 1.MP3", "/tmp/test.wav"],
  );
  for (const file of [
    "../x.wav",
    ".git/a.wav",
    "a/../b.mp3",
    "file.txt",
    "x\0.wav",
    "a\\b.wav",
  ])
    assert.equal(audioType(file), undefined);
});

test("full files, Safari probes, seeks, clamped and suffix ranges", () => {
  for (const [header, start, end] of [
    [undefined, 0, 99],
    ["bytes=0-1", 0, 1],
    ["bytes=50-", 50, 99],
    ["bytes=2-200", 2, 99],
    ["bytes=-3", 97, 99],
  ]) {
    assert.deepEqual(byteRange(header, 100), { start, end });
  }
  for (const header of [
    "bytes=-",
    "bytes=100-",
    "bytes=-0",
    "bytes=3-1",
    "bytes=0-1,5-6",
    "bad",
  ])
    assert.equal(byteRange(header, 100), undefined);
});

test("host reads only workspace audio, including when links are absolute", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "audio-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "workspace");
  await mkdir(root);
  await writeFile(join(root, "clip.wav"), "abcdef");
  await writeFile(join(dir, "private.wav"), "private");
  await symlink(join(dir, "private.wav"), join(root, "escape.wav"));
  const read = (file) => readAudio({ root, file, offset: 2, length: 3 });
  for (const file of ["clip.wav", join(root, "clip.wav")]) {
    const result = await read(file);
    assert.equal(result.size, 6);
    assert.equal(Buffer.from(result.data, "base64").toString(), "cde");
  }
  for (const file of ["escape.wav", "../private.wav", join(dir, "private.wav")])
    await assert.rejects(read(file));
});

test("parentheses, titles, mixed replies and literal examples", () => {
  assert.deepEqual(
    linkedAudio(
      '::audio{file="./mix 1.mp3"}\n[Mix](mix%201.mp3) [Take](exports/Take_(2).mp3 "Preview") [raw](take (3).wav) [external](//example.com/mix.wav)',
    ),
    ["exports/Take_(2).mp3", "take (3).wav"],
  );
  assert.deepEqual(
    linkedAudio('`::audio{file="clip.wav"}`\n[Play](clip.wav)'),
    ["clip.wav"],
  );
  assert.deepEqual(
    linkedAudio("[X](take_(a_(b)).mp3) [Y](take_%28a_%28b%29%29.mp3)"),
    ["take_(a_(b)).mp3"],
  );
});

test("independent seeks must match the revision that was initially loaded", async (t) => {
  const { default: plugin } = await import("./server.ts");
  const root = await mkdtemp(join(tmpdir(), "audio-seek-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = "take.wav";
  await writeFile(join(root, file), "abcdef");
  let handler;
  plugin({
    agents: { contributeInstructions() {} },
    sdk: {
      threads: { get: async () => ({ environmentId: "env" }) },
      environments: { get: async () => ({ path: root, hostId: "host" }) },
    },
    hosts: {
      experimental_client: () => ({ call: (_, args) => readAudio(args) }),
    },
    http: {
      route: (_method, _path, callback) => {
        handler = callback;
      },
    },
  });
  const request = (params = {}) =>
    handler({
      req: {
        raw: new Request("http://localhost/"),
        query: (key) => ({ thread: "thr_test", file, ...params })[key],
        header: () => "bytes=2-4",
      },
    });
  const info = async () => (await request({ info: "1" })).json();
  const initial = await info();
  const seek = await request(initial);
  assert.equal(seek.status, 206);
  assert.equal(await seek.text(), "cde");
  await writeFile(join(root, file), "new version");
  assert.equal((await request(initial)).status, 412);
  assert.equal((await request()).status, 412);
  assert.equal(await (await request(await info())).text(), "w v");
});
