import type { PluginSidebarThread as Thread } from "@get-bb/plugin-sdk/app";

export const sections = ["Waiting", "Active", "Finished"] as const;
export type Section = (typeof sections)[number];
export type View = { kind: "inbox" } | { kind: "archive"; projectId?: string };
export type Row = { section: Section; count: number } | { thread: Thread };

export function sectionFor(t: Thread): Section {
  if (
    t.hasPendingInteraction ||
    t.indicator === "waiting-for-input" ||
    t.runtimeStatus === "waiting-for-host" ||
    t.status === "error" ||
    t.queuedWork === "failed" ||
    t.status === "pending"
  )
    return "Waiting";
  if (
    t.runtimeStatus === "provisioning" ||
    t.status === "starting" ||
    t.status === "active" ||
    t.status === "stopping" ||
    t.activity.backgroundAgents ||
    t.activity.backgroundCommands ||
    t.activity.workflows
  )
    return "Active";
  return t.queuedWork === "waiting" ? "Waiting" : "Finished";
}

export function timestamp(t: Thread) {
  return (
    t.archivedAt ||
    t.experimental_statusChangedAt ||
    t.latestAttentionAt ||
    t.createdAt
  );
}

export function buildRows(
  threads: readonly Thread[],
  names: ReadonlyMap<string, string>,
  view: View,
  search: string,
  collapsed: ReadonlySet<Section>,
): Row[] {
  const query = search.trim().toLowerCase();
  const filtered = threads.filter((t) => {
    if (t.isHidden || Boolean(t.isArchived) !== (view.kind === "archive"))
      return false;
    if (
      view.kind === "archive" &&
      view.projectId &&
      t.projectId !== view.projectId
    )
      return false;
    return (
      !query ||
      t.displayTitle.toLowerCase().includes(query) ||
      names.get(t.projectId)?.toLowerCase().includes(query)
    );
  });
  const recent = (a: Thread, b: Thread) => timestamp(b) - timestamp(a);
  if (view.kind === "archive")
    return filtered.sort(recent).map((thread) => ({ thread }));
  const rows: Row[] = [];
  for (const section of sections) {
    const group = filtered.filter((t) => sectionFor(t) === section);
    if (!group.length) continue;
    rows.push({ section, count: group.length });
    if (collapsed.has(section)) continue;
    group.sort(
      (a, b) => Number(b.isPinned) - Number(a.isPinned) || recent(a, b),
    );
    for (const thread of group) rows.push({ thread });
  }
  return rows;
}

export function age(at: number, now: number) {
  const mins = Math.floor((now - at) / 60000);
  if (mins < 1) return "now";
  if (mins < 60) return mins + "m";
  if (mins < 1440) return Math.floor(mins / 60) + "h";
  return Math.floor(mins / 1440) + "d";
}
