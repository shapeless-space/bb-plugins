import { marked } from "marked";
import { audioType } from "./audio.ts";

export function linkedAudio(text: string) {
  if (!text.includes("[") || !text.includes(".")) return [];
  const files = new Map<string, string>();
  const embedded = new Set<string>();
  const key = (file: string) => file.replace(/^(?:\.\/)+/, "");
  function add(href: string) {
    try {
      const file = decodeURIComponent(href.replace(/^file:\/\/(?=\/)/, ""));
      if (!file.startsWith("//") && audioType(file)) files.set(key(file), file);
    } catch {
      /* Ignore malformed escapes. */
    }
  }
  marked.walkTokens(marked.lexer(text), (token) => {
    if (token.type === "link") add(token.href);
    if (token.type !== "text") return;
    // BB also accepts unescaped spaces in simple local destinations.
    for (const match of token.raw.matchAll(/\]\(/g)) {
      const start = match.index + 2;
      let depth = 1;
      for (let i = start; i < Math.min(token.raw.length, start + 4097); i++) {
        const char = token.raw[i];
        if (char === "\n") break;
        if (char === "(") depth++;
        if (char === ")" && --depth === 0) {
          const href = token.raw.slice(start, i);
          if (href.includes(" ")) add(href);
          break;
        }
      }
    }
    for (const match of token.raw.matchAll(
      /^\s*::audio\{[^\n}]*?\bfile=(?:"([^"\n]+)"|'([^'\n]+)'|([^\s}]+))[^\n}]*\}\s*$/gm,
    ))
      embedded.add(key(match[1] ?? match[2] ?? match[3]));
  });
  for (const file of embedded) files.delete(file);
  return [...files.values()];
}
