export const names = [
  "Folder",
  "CodeXml",
  "Terminal",
  "Cpu",
  "Database",
  "Cloud",
  "Globe",
  "Server",
  "Smartphone",
  "Laptop",
  "Bot",
  "BrainCircuit",
  "Rocket",
  "Zap",
  "Sparkles",
  "Star",
  "Heart",
  "Flame",
  "Sun",
  "Moon",
  "Mountain",
  "Leaf",
  "Flower2",
  "Coffee",
  "Gamepad2",
  "Music",
  "Guitar",
  "Headphones",
  "Mic",
  "Camera",
  "Video",
  "Image",
  "Palette",
  "PenTool",
  "BookOpen",
  "GraduationCap",
  "FlaskConical",
  "Atom",
  "Microscope",
  "House",
  "Building2",
  "Briefcase",
  "ShoppingBag",
  "Wallet",
  "ChartLine",
  "Calendar",
  "Mail",
  "MessageCircle",
  "Users",
  "Shield",
  "Lock",
  "KeyRound",
  "Wrench",
  "Hammer",
  "Boxes",
  "Package",
  "Layers",
  "GitBranch",
  "Bug",
  "Cat",
  "Dog",
  "Fish",
  "Bird",
  "Bike",
  "Plane",
  "Ship",
  "Compass",
  "MapPin",
  "Lightbulb",
  "Radio",
  "Telescope",
] as const;
export type Style = {
  icon: (typeof names)[number] | null;
  color: string;
  threads: string | null;
};
export const palette = [
  "#ea626c",
  "#ed8748",
  "#e2ae36",
  "#86bc42",
  "#29b887",
  "#26adbe",
  "#4495ef",
  "#7975ef",
  "#aa6ee8",
  "#df62ae",
  "#8a96a9",
  "#ab886e",
];

export function defaults(id: string): Style {
  let hash = 0;
  for (const char of id)
    hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0;
  return { icon: null, color: palette[hash % palette.length], threads: null };
}

export function initials(name: string) {
  const words = name
    .normalize()
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2")
    .match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu);
  if (!words) return "?";
  const chars = (word: string) =>
    Array.from(
      new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(word),
      (s) => s.segment,
    );
  const first = chars(words[0]);
  return chars(
    (
      first[0] + (words[1] ? chars(words[1])[0] : (first[1] ?? ""))
    ).toUpperCase(),
  )
    .slice(0, 2)
    .join("");
}

export function ink(color: string) {
  const [r, g, b] = color
    .slice(1)
    .match(/../g)!
    .map((hex) => {
      const c = parseInt(hex, 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000" : "#fff";
}
