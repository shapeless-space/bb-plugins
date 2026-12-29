const types = new Map(
  Object.entries({
    mp3: "audio/mpeg",
    wav: "audio/wav",
    m4a: "audio/mp4",
    aac: "audio/aac",
    flac: "audio/flac",
    ogg: "audio/ogg",
    oga: "audio/ogg",
    opus: "audio/ogg",
    webm: "audio/webm",
    aif: "audio/aiff",
    aiff: "audio/aiff",
  }),
);

export function audioType(file: string) {
  if (
    !file ||
    file.length > 4096 ||
    /[\\:\x00-\x1f]/.test(file) ||
    file
      .split("/")
      .some((part) => part === ".." || (part.startsWith(".") && part !== "."))
  )
    return;
  const ext = /\.([a-z0-9]+)$/i.exec(file)?.[1];
  return ext && types.get(ext.toLowerCase());
}

// Inclusive HTTP offsets, including Safari's initial bytes=0-1 probe.
export function byteRange(header: string | undefined, size: number) {
  if (header === undefined) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2])) return;
  const start = match[1]
    ? Number(match[1])
    : Math.max(0, size - Number(match[2]));
  const end =
    match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (start <= end) return { start, end };
}
