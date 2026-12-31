import { createPortal } from "react-dom";
import { useState, useMemo, useEffect, useCallback, useRef } from "react";
import {
  definePluginApp,
  useRpc,
  useRealtime,
  useRealtimeConnectionState,
  experimental_useSidebarThreads as useThreads,
  type PluginSidebarProject,
  type PluginSidebarThread,
  type PluginThreadListProps,
  experimental_ThreadActionsContextMenu as ContextMenu,
  experimental_ThreadActionsMenu as Menu,
  experimental_ThreadStatusGlyph as Glyph,
  experimental_resolveThreadStatus as resolveStatus,
  useSidebarThreadDraft,
  useSidebarThreadRowStatus,
  useSidebarThreadShortcut,
  experimental_useSidebarThreadSplit as useSplit,
  ThreadTitle,
} from "@get-bb/plugin-sdk/app";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Folder,
  CodeXml,
  Terminal,
  Cpu,
  Database,
  Cloud,
  Globe,
  Server,
  Smartphone,
  Laptop,
  Bot,
  BrainCircuit,
  Rocket,
  Zap,
  Sparkles,
  Star,
  Heart,
  Flame,
  Sun,
  Moon,
  Mountain,
  Leaf,
  Flower2,
  Coffee,
  Gamepad2,
  Music,
  Guitar,
  Headphones,
  Mic,
  Camera,
  Video,
  Image,
  Palette,
  PenTool,
  BookOpen,
  GraduationCap,
  FlaskConical,
  Atom,
  Microscope,
  House,
  Building2,
  Briefcase,
  ShoppingBag,
  Wallet,
  ChartLine,
  Calendar,
  Mail,
  MessageCircle,
  Users,
  Shield,
  Lock,
  KeyRound,
  Wrench,
  Hammer,
  Boxes,
  Package,
  Layers,
  GitBranch,
  Bug,
  Cat,
  Dog,
  Fish,
  Bird,
  Bike,
  Plane,
  Ship,
  Compass,
  MapPin,
  Lightbulb,
  Radio,
  Telescope,
  ChevronRight,
  Plus,
  Ellipsis,
  Check,
  Pin,
} from "lucide-react";
import { defaults, initials, ink, names, palette, type Style } from "./model";
import type { rpcContract } from "./server";
const icons = {
  Folder,
  CodeXml,
  Terminal,
  Cpu,
  Database,
  Cloud,
  Globe,
  Server,
  Smartphone,
  Laptop,
  Bot,
  BrainCircuit,
  Rocket,
  Zap,
  Sparkles,
  Star,
  Heart,
  Flame,
  Sun,
  Moon,
  Mountain,
  Leaf,
  Flower2,
  Coffee,
  Gamepad2,
  Music,
  Guitar,
  Headphones,
  Mic,
  Camera,
  Video,
  Image,
  Palette,
  PenTool,
  BookOpen,
  GraduationCap,
  FlaskConical,
  Atom,
  Microscope,
  House,
  Building2,
  Briefcase,
  ShoppingBag,
  Wallet,
  ChartLine,
  Calendar,
  Mail,
  MessageCircle,
  Users,
  Shield,
  Lock,
  KeyRound,
  Wrench,
  Hammer,
  Boxes,
  Package,
  Layers,
  GitBranch,
  Bug,
  Cat,
  Dog,
  Fish,
  Bird,
  Bike,
  Plane,
  Ship,
  Compass,
  MapPin,
  Lightbulb,
  Radio,
  Telescope,
};
function useStyles() {
  const rpc = useRpc<typeof rpcContract>();
  const [styles, setStyles] = useState(new Map<string, Style>());
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++version.current;
    try {
      const rows = await rpc.call("list");
      if (seq === version.current) {
        setStyles(new Map(rows.map((r) => [r.id, r.style])));
        setLoaded(true);
        setError(false);
      }
    } catch {
      if (seq === version.current) setError(true);
    }
  }, [rpc]);
  useEffect(() => {
    void refresh();
    return () => {
      version.current++;
    };
  }, [refresh]);
  useRealtime("styles-changed", refresh);
  // Badge updates are ephemeral, so recover changes missed while offline.
  const connection = useRealtimeConnectionState();
  const interrupted = useRef(false);
  useEffect(() => {
    if (connection === "reconnecting") interrupted.current = true;
    if (connection === "connected" && interrupted.current) {
      interrupted.current = false;
      void refresh();
    }
  }, [connection, refresh]);
  return { styles, error, refresh, rpc, loaded };
}
function Badge({
  name,
  value,
  size = 24,
}: {
  name: string;
  value: Style;
  size?: number;
}) {
  const Icon = value.icon && icons[value.icon];
  return (
    <span
      aria-hidden
      style={{
        display: "inline-flex",
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        fontWeight: 700,
        width: size,
        height: size,
        background: value.color,
        color: ink(value.color),
        borderRadius: size * 0.27,
        fontSize: size * 0.46,
        lineHeight: 1,
        boxShadow: "inset 0 0 0 1px #8884",
      }}
    >
      {Icon ? <Icon size={size * 0.66} /> : initials(name)}
    </span>
  );
}
function Colors({
  label,
  color,
  change,
}: {
  label: string;
  color: string;
  change: (color: string) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-2 font-medium">{label}</legend>
      <div className="flex flex-wrap items-center gap-2">
        {palette.map((c) => (
          <button
            key={c}
            title={c}
            aria-label={label + " " + c}
            aria-pressed={color === c}
            className="flex size-7 cursor-pointer items-center justify-center rounded-full hover:scale-110"
            style={{ background: c, color: ink(c) }}
            onClick={() => change(c)}
          >
            {color === c && <Check size={16} />}
          </button>
        ))}
        <label className="flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1 font-mono text-xs">
          <input
            type="color"
            aria-label={"Custom " + label}
            className="size-5 cursor-pointer"
            value={color}
            onChange={(e) => change(e.target.value)}
          />
          {color}
        </label>
      </div>
    </fieldset>
  );
}
const button =
  "cursor-pointer rounded-md border px-3 py-2 hover:bg-muted disabled:opacity-50";
function Editor({
  project,
  saved,
  store,
}: {
  project: PluginSidebarProject;
  saved: Style;
  store: ReturnType<typeof useStyles>;
}) {
  const [value, set] = useState(saved);
  useEffect(() => {
    set(saved);
  }, [saved.color, saved.threads, saved.icon]);
  const [query, search] = useState("");
  const [status, report] = useState("");
  const busy = status === "Saving…";
  function update(patch: Partial<Style>) {
    set({ ...value, ...patch });
    report("");
  }
  async function save(reset: boolean) {
    report("Saving…");
    try {
      await store.rpc.call("save", {
        id: project.id,
        style: reset ? null : value,
      });
      if (reset) set(defaults(project.id));
      await store.refresh();
      report("Saved");
    } catch {
      report("Could not save. Try again.");
    }
  }
  const color = value.threads ?? value.color;
  const choices = names.filter((n) =>
    n.toLowerCase().includes(query.toLowerCase().trim()),
  );
  return (
    <fieldset disabled={busy} className="min-w-0 space-y-5">
      <div className="rounded-xl border p-4">
        <div className="flex items-center gap-3 font-semibold">
          <Badge name={project.name} value={value} size={36} />
          <span className="truncate">{project.name}</span>
        </div>
        <div className="ml-4 mt-2 rounded-r-md px-4 py-2" style={accent(color)}>
          Thread preview
        </div>
      </div>
      <Colors
        label="Project colour"
        color={value.color}
        change={(color) => update({ color })}
      />
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={!value.threads}
          onChange={(e) =>
            update({ threads: e.target.checked ? null : value.color })
          }
        />
        Use the project colour for threads
      </label>
      {value.threads && (
        <Colors
          label="Thread colour"
          color={value.threads}
          change={(threads) => update({ threads })}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          className={button + " flex items-center gap-2 aria-pressed:bg-muted"}
          aria-pressed={!value.icon}
          onClick={() => update({ icon: null })}
        >
          <Badge name={project.name} value={{ ...value, icon: null }} />
          Automatic initials
        </button>
        <input
          className="min-w-0 flex-1 rounded-md border px-3 py-2"
          type="search"
          aria-label="Search Lucide icons"
          placeholder="Search Lucide icons"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </div>
      <div
        className="grid gap-1"
        style={{ gridTemplateColumns: "repeat(auto-fill,minmax(40px,1fr))" }}
      >
        {choices.map((n) => {
          const Icon = icons[n];
          return (
            <button
              key={n}
              aria-label={n}
              title={n}
              aria-pressed={value.icon === n}
              onClick={() => update({ icon: n })}
              className="flex h-10 cursor-pointer items-center justify-center rounded-lg hover:bg-muted"
              style={
                value.icon === n
                  ? { background: value.color, color: ink(value.color) }
                  : {}
              }
            >
              <Icon size={20} />
            </button>
          );
        })}
      </div>
      {!choices.length && <p>No matching icons</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button
          className={
            button +
            " bg-primary text-primary-foreground hover:opacity-80 hover:bg-primary"
          }
          onClick={() => save(false)}
        >
          Save changes
        </button>
        <button className={button} onClick={() => save(true)}>
          Reset to automatic
        </button>
        <span role="status">{status}</span>
      </div>
    </fieldset>
  );
}
function Page() {
  const { projects, status } = useThreads();
  const store = useStyles();
  const [id, select] = useState("");
  const sorted = [...projects].sort((a, b) => a.name.localeCompare(b.name));
  const project = sorted.find((p) => p.id === id) ?? sorted[0];
  return (
    <div className="h-full overflow-y-auto">
      <main className="mx-auto max-w-2xl space-y-5 p-5 text-sm">
        <h1 className="text-xl font-semibold">Project Badges</h1>
        <p className="text-muted-foreground">
          Choose Project Badges in Settings → Appearance → Thread list for
          project groups, or keep Thread Inbox for status groups. In BB’s
          standard list, enable Organize → Rows → Metadata.
        </p>
        {store.error ? (
          <button className={button} onClick={store.refresh}>
            Could not load colours. Retry
          </button>
        ) : !store.loaded ? (
          "Loading…"
        ) : project ? (
          <>
            <select
              aria-label="Project"
              className="w-full rounded-md border bg-background p-2"
              value={project.id}
              onChange={(e) => select(e.target.value)}
            >
              {sorted.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <Editor
              key={project.id}
              project={project}
              saved={store.styles.get(project.id) ?? defaults(project.id)}
              store={store}
            />
          </>
        ) : status === "loading" ? (
          "Loading…"
        ) : (
          "No projects available"
        )}
      </main>
    </div>
  );
}
function accent(color: string) {
  return { borderLeft: "3px solid " + color, backgroundColor: color + "15" };
}
function ThreadRow({
  thread: t,
  active,
  color,
  onNavigate,
}: {
  thread: PluginSidebarThread;
  active: boolean;
  color: string;
  onNavigate: () => void;
}) {
  const shortcut = useSidebarThreadShortcut(t.id);
  const { splitProps } = useSplit(t.id);
  const status = resolveStatus({
    thread: t,
    hiddenThreads: [],
    hasUnsubmittedDraft: useSidebarThreadDraft(t.id).hasUnsubmittedDraft,
    rowStatus: useSidebarThreadRowStatus(t.id),
  });
  return (
    <div
      className={
        "group ml-5 flex h-full items-center rounded-r-md pr-1 " +
        (active ? "bg-muted font-semibold" : "hover:bg-muted")
      }
      style={{
        ...accent(color),
        backgroundColor: active ? color + "36" : undefined,
      }}
    >
      <ContextMenu thread={t}>
        <a
          {...splitProps}
          data-sidebar-thread-shortcut-target=""
          data-sidebar-thread-id={t.id}
          href={t.href}
          aria-current={active ? "page" : undefined}
          title={t.displayTitle}
          className={
            "flex h-full min-w-0 flex-1 items-center gap-1 px-2 " +
            (t.isUnread ? "font-semibold" : "")
          }
          onClick={(e) => {
            if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey)
              onNavigate();
          }}
        >
          <Glyph
            indicator={status.indicator}
            rowStatus={status.rowStatus}
            size="compact"
          />
          {t.isPinned && <Pin size={12} />}
          <span className="truncate">
            <ThreadTitle threadId={t.id} />
          </span>
          {shortcut && <kbd>{shortcut.label}</kbd>}
        </a>
      </ContextMenu>
      <Menu
        thread={t}
        trigger={(props) => (
          <button
            {...props}
            className={
              props.className +
              " cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground"
            }
            aria-label={"Actions for " + t.displayTitle}
          >
            <Ellipsis size={16} />
          </button>
        )}
      />
    </div>
  );
}
type Row = {
  project: PluginSidebarProject;
  thread?: PluginSidebarThread;
  count: number;
};
function Sidebar({
  activeThreadId,
  activeProjectId,
  onNavigate,
  experimental_scrollElement,
  isCompactViewport,
}: PluginThreadListProps) {
  const { threads, projects, status } = useThreads();
  const { styles, error, refresh } = useStyles();
  const [closed, toggle] = useState(new Set<string>());
  const rows = useMemo(() => {
    const groups = new Map<string, PluginSidebarThread[]>();
    for (const t of threads) {
      if (t.isArchived || t.isHidden) continue;
      if (!groups.has(t.projectId)) groups.set(t.projectId, []);
      groups.get(t.projectId)!.push(t);
    }
    const result: Row[] = [];
    const ordered = [...projects];
    for (const id of groups.keys())
      if (!projects.some((p) => p.id === id))
        ordered.push({
          id,
          name: "Other threads",
          href: "",
          settingsHref: "",
          isPersonal: false,
        });
    for (const project of ordered.sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const group = groups.get(project.id) ?? [];
      const count = group.length;
      result.push({ project, count });
      if (!closed.has(project.id))
        for (const thread of group.sort(
          (a, b) =>
            Number(b.isPinned) - Number(a.isPinned) ||
            b.updatedAt - a.updatedAt,
        ))
          result.push({ project, thread, count });
    }
    return result;
  }, [threads, projects, closed]);
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => experimental_scrollElement,
    estimateSize: (i) => (isCompactViewport ? 44 : rows[i].thread ? 32 : 40),
    getItemKey: (i) => rows[i].thread?.id ?? "project:" + rows[i].project.id,
    overscan: 10,
  });
  const index = rows.findIndex((r) => r.thread?.id === activeThreadId);
  useEffect(() => {
    if (index >= 0) list.scrollToIndex(index, { align: "auto" });
  }, [activeThreadId, index, list]);
  if (status === "error") return <p>Could not load projects</p>;
  return (
    <>
      {error && <button onClick={refresh}>Retry loading colours</button>}
      <div
        className="relative mx-2 text-sm"
        style={{ height: list.getTotalSize() }}
      >
        {list.getVirtualItems().map((item) => {
          const { project: p, thread, count } = rows[item.index];
          const value = styles.get(p.id) ?? defaults(p.id);
          const open = !closed.has(p.id);
          return (
            <div
              key={String(item.key)}
              className="absolute inset-x-0 top-0 py-px"
              style={{
                height: item.size,
                transform: "translateY(" + item.start + "px)",
              }}
            >
              {thread ? (
                <ThreadRow
                  thread={thread}
                  active={thread.id === activeThreadId}
                  color={value.threads ?? value.color}
                  onNavigate={onNavigate}
                />
              ) : (
                <div
                  className={
                    "flex h-full items-center rounded-md px-1 hover:bg-muted " +
                    (activeProjectId === p.id ? "font-semibold" : "font-medium")
                  }
                >
                  <button
                    aria-expanded={open}
                    title={p.name}
                    className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2"
                    onClick={() =>
                      toggle((prev) => {
                        const next = new Set(prev);
                        if (open) next.add(p.id);
                        else next.delete(p.id);
                        return next;
                      })
                    }
                  >
                    <ChevronRight
                      size={12}
                      className={open ? "rotate-90" : ""}
                    />
                    <Badge name={p.name} value={value} />
                    <span className="truncate">{p.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {count}
                    </span>
                  </button>
                  {p.href && (
                    <a
                      href={p.href}
                      onClick={onNavigate}
                      className="rounded p-1 hover:bg-background"
                      aria-label={"New thread in " + p.name}
                    >
                      <Plus size={16} />
                    </a>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
type BadgeTarget = {
  element: HTMLSpanElement;
  projectId: string;
  projectName: string;
  key: number;
};

// BB's v1 metadata slot renders all providers together. Thread Inbox supplies
// dedicated empty spans so this badge can precede the title on the same line.
function InboxOverlay() {
  const [targets, setTargets] = useState(
    new Map<HTMLSpanElement, BadgeTarget>(),
  );
  const nextKey = useRef(0);
  useEffect(() => {
    function mount(event: Event) {
      const { element, projectId, projectName } =
        (event as CustomEvent).detail ?? {};
      if (
        !(element instanceof HTMLSpanElement) ||
        typeof projectId !== "string" ||
        !projectId ||
        typeof projectName !== "string"
      )
        return;
      const key = nextKey.current++;
      setTargets((previous) => {
        const old = previous.get(element);
        if (old?.projectId === projectId && old?.projectName === projectName)
          return previous;
        return new Map(previous).set(element, {
          element,
          projectId,
          projectName,
          key,
        });
      });
    }
    function unmount(event: Event) {
      const { element, projectId } = (event as CustomEvent).detail ?? {};
      if (!(element instanceof HTMLSpanElement)) return;
      setTargets((previous) => {
        if (previous.get(element)?.projectId !== projectId) return previous;
        const next = new Map(previous);
        next.delete(element);
        return next;
      });
    }
    document.addEventListener("project-badges:mount", mount);
    document.addEventListener("project-badges:unmount", unmount);
    document.dispatchEvent(new CustomEvent("project-badges:ready"));
    return () => {
      document.removeEventListener("project-badges:mount", mount);
      document.removeEventListener("project-badges:unmount", unmount);
    };
  }, []);
  return targets.size ? <InboxBadges targets={targets} /> : null;
}

function InboxBadges({
  targets,
}: {
  targets: Map<HTMLSpanElement, BadgeTarget>;
}) {
  const { styles } = useStyles();
  return Array.from(
    targets.values(),
    ({ element, projectId, projectName, key }) => {
      const value = styles.get(projectId) ?? defaults(projectId);
      return createPortal(
        <span
          title={projectName}
          className="inline-flex items-center align-middle"
          style={{
            borderRadius: 5,
            boxShadow:
              value.threads && value.threads !== value.color
                ? "0 0 0 2px " + value.threads
                : undefined,
          }}
        >
          <Badge name={projectName} value={value} size={18} />
        </span>,
        element,
        key,
      );
    },
  );
}

function useBadges() {
  const { projects } = useThreads();
  const { styles } = useStyles();
  return useMemo(
    () =>
      new Map(
        projects.map((p) => [
          p.id,
          { name: p.name, value: styles.get(p.id) ?? defaults(p.id) },
        ]),
      ),
    [projects, styles],
  );
}
export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "inbox-badges",
    component: InboxOverlay,
  });
  app.slots.navPanel({
    id: "icons",
    title: "Project Badges",
    icon: "Palette",
    path: "icons",
    component: Page,
  });
  app.slots.experimental_threadList({
    id: "projects",
    title: "Project Badges",
    description:
      "Group active threads by project, with icons and colour accents.",
    component: Sidebar,
  });
  app.slots.experimental_threadRowMetadata<ReturnType<typeof useBadges>>({
    id: "project",
    useData: useBadges,
    component: ({ thread, data }) => {
      const entry = data.get(thread.projectId);
      if (!entry) return null;
      return (
        <span
          className="inline-flex items-center gap-1 rounded-r px-1"
          title={entry.name}
          style={accent(entry.value.threads ?? entry.value.color)}
        >
          <Badge {...entry} size={16} />
          <span className="max-w-24 truncate">{entry.name}</span>
        </span>
      );
    },
  });
});
