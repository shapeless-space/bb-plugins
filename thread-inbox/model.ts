import type { PluginSidebarThread as Thread } from "@get-bb/plugin-sdk/app";

export const sections = ["Waiting", "Finished", "Active"] as const;
export type Section = (typeof sections)[number];
export type View = { kind: "inbox" } | { kind: "archive"; projectId?: string };
type Header = { section: Section; count: number; key: string };
export type Row =
  Header | (Header & { projectId: string; name: string }) | { thread: Thread };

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
    t.status === "stopping"
  )
    return "Active";
  return t.queuedWork === "waiting" ? "Waiting" : "Finished";
}

export function backgroundWork({
  backgroundCommands,
  backgroundAgents,
  workflows,
}: Thread["activity"]) {
  const count = backgroundCommands + backgroundAgents + workflows;
  if (!count) return null;
  const describe = (n: number, unit: string) =>
    n ? n + " " + unit + (n === 1 ? "" : "s") : "";
  const detail = [
    describe(backgroundCommands, "command"),
    describe(backgroundAgents, "agent"),
    describe(workflows, "workflow"),
  ]
    .filter(Boolean)
    .join(", ");
  return { count, label: "Background: " + detail };
}

export function timestamp(t: Thread) {
  return (
    t.archivedAt ||
    t.experimental_statusChangedAt ||
    t.latestAttentionAt ||
    t.createdAt
  );
}

const projectOrder = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export function matchingThreads(
  threads: readonly Thread[],
  names: ReadonlyMap<string, string>,
  view: View,
  search: string,
) {
  const query = search.trim().toLowerCase();
  return threads.filter((t) => {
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
}

export function buildRows(
  threads: readonly Thread[],
  names: ReadonlyMap<string, string>,
  view: View,
  search: string,
  collapsed: ReadonlySet<string>,
): Row[] {
  const filtered = matchingThreads(threads, names, view, search);
  const recent = (a: Thread, b: Thread) => timestamp(b) - timestamp(a);
  if (view.kind === "archive")
    return filtered.sort(recent).map((thread) => ({ thread }));
  const rows: Row[] = [];
  for (const section of sections) {
    const group = filtered.filter((t) => sectionFor(t) === section);
    if (!group.length) continue;
    rows.push({ section, key: section, count: group.length });
    if (collapsed.has(section)) continue;
    const projects = new Map<string, Thread[]>();
    for (const thread of group) {
      const project = projects.get(thread.projectId);
      if (project) project.push(thread);
      else projects.set(thread.projectId, [thread]);
    }
    const ordered = [...projects.keys()].sort((a, b) => {
      const left = names.get(a);
      const right = names.get(b);
      return (
        Number(!left) - Number(!right) ||
        projectOrder.compare(left ?? "", right ?? "") ||
        a.localeCompare(b)
      );
    });
    for (const projectId of ordered) {
      const project = projects.get(projectId)!;
      const key = section + ":" + projectId;
      const name = names.get(projectId) || "Unknown project";
      rows.push({ section, key, projectId, name, count: project.length });
      if (collapsed.has(key)) continue;
      project.sort(
        (a, b) => Number(b.isPinned) - Number(a.isPinned) || recent(a, b),
      );
      for (const thread of project) rows.push({ thread });
    }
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
