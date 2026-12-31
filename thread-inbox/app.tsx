import { useState, useLayoutEffect, useEffect, useMemo, useRef } from "react";
import {
  definePluginApp,
  useBbNavigate,
  experimental_usePluginId,
  experimental_useSidebarThreads as useThreads,
  type PluginThreadListProps,
  type PluginSidebarThread as Thread,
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
  ChevronsUpDown,
  ChevronRight,
  Ellipsis,
  Pin,
  ArrowLeft,
  Folder,
  Inbox,
  SlidersHorizontal,
  MessageCirclePlus,
  Archive,
  Search,
  Activity,
  CircleCheck,
  CircleAlert,
  Layers,
} from "lucide-react";
import { InboxSheet, type Panel, type Density } from "./projects";
import {
  age,
  backgroundWork,
  buildRows,
  sectionFor,
  timestamp,
  type View,
  type Section,
  type Row,
} from "./model";

import { ProjectBadge, icons, colors } from "./headers";

function sectionGap(row: Row, index: number) {
  return index > 0 && "section" in row && !("projectId" in row) ? 7 : 0;
}

// On desktop the menu can cover a timestamp, but a shortcut needs its own
// space even on hover or focus. Opacity keeps the trigger in the tab order.
const desktopTime =
  "pointer-fine:min-w-6 pointer-fine:group-hover/thread:invisible " +
  "pointer-fine:group-focus-within/thread:invisible " +
  "pointer-fine:group-has-aria-expanded/thread:invisible";
const desktopActions =
  "pointer-fine:w-[34px] " +
  "pointer-fine:pointer-events-none pointer-fine:opacity-0 " +
  "group-hover/thread:pointer-events-auto group-hover/thread:opacity-100 " +
  "group-focus-within/thread:pointer-events-auto group-focus-within/thread:opacity-100 " +
  "aria-expanded:pointer-events-auto aria-expanded:opacity-100";

function ThreadRow({
  thread: t,
  compact,
  density,
  active,
  project,
  now,
  onNavigate,
}: {
  thread: Thread;
  compact: boolean;
  density: Density;
  active: boolean;
  project: string;
  now: number;
  onNavigate: () => void;
}) {
  const shortcut = useSidebarThreadShortcut(t.id);
  const overlayTime = !compact && !shortcut;
  const { splitProps } = useSplit(t.id);
  const status = resolveStatus({
    thread: t,
    hiddenThreads: [],
    hasUnsubmittedDraft: useSidebarThreadDraft(t.id).hasUnsubmittedDraft,
    rowStatus: useSidebarThreadRowStatus(t.id),
  });
  const background = backgroundWork(t.activity);
  const section = t.isArchived ? null : sectionFor(t);
  const finishedWithWork = background && section === "Finished";
  const running = section === "Active" && status.indicator === "runtime";
  const failed = t.status === "error" || t.queuedWork === "failed";
  const label = [
    project,
    t.displayTitle,
    finishedWithWork
      ? "Agent finished"
      : status.label || (failed ? "Failed" : t.runtimeStatus),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      style={{
        fontSize: (compact ? 14 : 13) + (density === "Comfortable" ? 1 : 0),
      }}
      className={
        "group/thread relative flex h-full items-center rounded-md " +
        (active ? "bg-muted font-medium" : "hover:bg-muted/70")
      }
    >
      <ContextMenu thread={t}>
        <a
          {...splitProps}
          data-sidebar-thread-shortcut-target=""
          data-sidebar-thread-id={t.id}
          href={t.href}
          aria-current={active ? "page" : undefined}
          aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
          title={label}
          className={
            "flex h-full min-w-0 flex-1 items-center gap-1.5 " +
            (t.isArchived ? "pl-2 " : "pl-3 ") +
            (overlayTime ? "pointer-fine:pr-2 " : "") +
            (t.isUnread ? "font-semibold" : "")
          }
          onClick={(e) => {
            if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey)
              onNavigate();
          }}
        >
          <span className="flex w-4 shrink-0 justify-center">
            {failed && !t.hasPendingInteraction ? (
              <CircleAlert
                size={14}
                aria-label="Failed"
                className="text-destructive"
              />
            ) : running ? (
              <Activity
                size={15}
                strokeWidth={2.25}
                aria-label={status.label ?? "Agent running"}
                className={colors.Active + " motion-safe:animate-pulse"}
              />
            ) : finishedWithWork &&
              !status.rowStatus &&
              [
                "background-command",
                "background-agent",
                "workflow",
                "none",
              ].includes(status.indicator) ? (
              <CircleCheck
                size={14}
                aria-label="Agent finished"
                className={colors.Finished}
              />
            ) : (
              <Glyph
                indicator={status.indicator}
                rowStatus={status.rowStatus}
                archived={t.isArchived}
                size="compact"
              />
            )}
          </span>
          {t.isPinned && <Pin size={12} className="shrink-0" />}
          <span
            className={
              "min-w-0 flex-1 " +
              (compact
                ? "line-clamp-2 leading-[18px] [&>span]:whitespace-normal!"
                : "truncate")
            }
          >
            <ThreadTitle threadId={t.id} />
          </span>
          {background && (
            <span
              title={background.label}
              aria-label={background.label}
              role="img"
              className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium tabular-nums text-muted-foreground"
            >
              <Layers size={13} aria-hidden="true" />
              {background.count}
            </span>
          )}
          <span
            className={
              "shrink-0 text-right text-[11px] font-normal tabular-nums text-muted-foreground " +
              (overlayTime ? desktopTime : "")
            }
          >
            {shortcut?.label ?? age(timestamp(t), now)}
          </span>
        </a>
      </ContextMenu>
      <Menu
        thread={t}
        trigger={(props) => (
          <button
            {...props}
            aria-label={"Actions for " + t.displayTitle}
            className={
              (props.className ?? "") +
              " flex h-full w-11 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground " +
              (compact ? "" : desktopActions) +
              (overlayTime ? " pointer-fine:absolute pointer-fine:right-0" : "")
            }
          >
            <Ellipsis size={15} />
          </button>
        )}
      />
    </div>
  );
}
const inbox: View = { kind: "inbox" };
const activeOnly = ["active"] as const,
  withArchive = ["active", "archived"] as const;
function Sidebar({
  activeThreadId,
  activeProjectId,
  isCompactViewport: compact,
  onNavigate,
  experimental_scrollElement: scroll,
}: PluginThreadListProps) {
  const [view, setView] = useState<View>(inbox);
  const [panel, open] = useState<Panel | null>(null);
  const [collapsed, collapse] = useState(new Set<string>());
  const navigate = useBbNavigate();
  const densityKey = experimental_usePluginId() + ":row-density";
  const [density, setDensity] = useState<Density>(() => {
    try {
      if (window.localStorage.getItem(densityKey) === "Comfortable")
        return "Comfortable";
    } catch {
      /* Storage is optional. */
    }
    return "Compact";
  });
  function chooseDensity(next: Density) {
    setDensity(next);
    try {
      window.localStorage.setItem(densityKey, next);
    } catch {
      /* Keep the in-memory preference. */
    }
  }
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const archived = view.kind === "archive";
  const {
    threads,
    projects,
    status,
    experimental_archived: page,
  } = useThreads({
    experimental_lifecycles:
      archived || panel === "Archive" ? withArchive : activeOnly,
  });
  const names = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );
  const rows = useMemo(
    () => buildRows(threads, names, view, "", collapsed),
    [threads, names, view, collapsed],
  );
  const height = compact
    ? density === "Compact"
      ? 44
      : 50
    : density === "Compact"
      ? 30
      : 36;
  const headerHeight = compact ? 44 : 36;
  // Reserve the gap both at the end of the list and when revealing a thread.
  const barGap = 8;
  const barHeight = (compact ? 60 : 56) + barGap;
  const projectId = (archived && view.projectId) || activeProjectId;
  const project = projectId ? names.get(projectId) : undefined;
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll,
    estimateSize: (index) => height + sectionGap(rows[index], index),
    getItemKey: (i) => {
      const r = rows[i];
      return "thread" in r ? r.thread.id : r.key;
    },
    overscan: 8,
    scrollMargin: headerHeight,
    scrollPaddingEnd: barHeight,
  });
  useLayoutEffect(() => {
    list.measure();
  }, [height, list]);
  const returnTop = useRef(0);
  const previous = useRef<string | null>(null);
  const pending = useRef<Section | number | null>(null);
  function change(next: View) {
    if (!archived && next.kind === "archive")
      returnTop.current = scroll.scrollTop;
    pending.current = next.kind === "archive" ? 0 : returnTop.current;
    open(null);
    setView(next);
  }
  function jump(section: Section) {
    collapse(
      (prev) =>
        new Set(
          [...prev].filter(
            (k) => k !== section && !k.startsWith(section + ":"),
          ),
        ),
    );
    pending.current = section;
    open(null);
  }
  useLayoutEffect(() => {
    const target = pending.current;
    if (target === null) return;
    pending.current = null;
    // Explicit navigation takes priority if it also reveals the active thread.
    previous.current = activeThreadId;
    if (typeof target === "number") {
      scroll.scrollTop = target;
      return;
    }
    const index = rows.findIndex((r) => "section" in r && r.key === target);
    if (index >= 0) {
      // The virtualizer includes the gaps between status sections.
      const targetOffset = list.getOffsetForIndex(index, "start");
      if (targetOffset) scroll.scrollTop = targetOffset[0];
    }
  }, [rows, scroll, list, view, activeThreadId]);
  useEffect(() => {
    if (!activeThreadId) {
      previous.current = null;
      return;
    }
    if (activeThreadId === previous.current) return;
    const index = rows.findIndex(
      (r) => "thread" in r && r.thread.id === activeThreadId,
    );
    if (index < 0) return;
    previous.current = activeThreadId;
    list.scrollToIndex(index, { align: "auto" });
  }, [activeThreadId, rows, list]);
  function toggle(key: string) {
    collapse((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }
  const loading =
    status === "loading" || (archived && page?.status === "loading");
  const error = status === "error" || (archived && page?.status === "error");
  const title = archived && view.projectId ? names.get(view.projectId) : null;
  const control = compact
    ? "flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-muted"
    : "flex size-8 shrink-0 items-center justify-center rounded-md hover:bg-muted";
  const shortcut =
    "flex h-full min-w-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-lg text-[10.5px] leading-[14px] text-muted-foreground hover:bg-muted hover:text-foreground";
  return (
    <div className="flex min-h-full shrink-0 flex-col text-sm">
      <div className="mx-2">
        <div
          className="flex items-center gap-1"
          style={{ height: headerHeight }}
        >
          {archived && (
            <button
              className={control}
              aria-label="Back to inbox"
              onClick={() => change(inbox)}
            >
              <ArrowLeft size={17} />
            </button>
          )}
          {archived ? (
            <button
              className="h-full min-w-0 flex-1 truncate text-left font-medium"
              onClick={() => open("Projects")}
            >
              {title ? title + " archive" : "All archives"}
            </button>
          ) : (
            <strong className="flex-1 pl-2 font-semibold">Thread Inbox</strong>
          )}
          <button
            className={control}
            aria-label="Browse archive"
            title="Browse archive"
            onClick={() => open("Archive")}
          >
            <Archive size={16} />
          </button>
          <button
            className={control}
            aria-label="Inbox settings"
            title="Inbox settings"
            onClick={() => open("Settings")}
          >
            <SlidersHorizontal size={16} />
          </button>
        </div>
        <div className="relative" style={{ height: list.getTotalSize() }}>
          {list.getVirtualItems().map((item) => {
            const row = rows[item.index];
            const project = "projectId" in row ? row : null;
            const Icon = "section" in row ? icons[row.section] : null;
            return (
              <div
                key={item.key}
                className="absolute inset-x-0 top-0"
                style={{
                  height: item.size,
                  paddingTop: sectionGap(row, item.index),
                  transform:
                    "translateY(" + (item.start - headerHeight) + "px)",
                }}
              >
                {"section" in row ? (
                  <button
                    aria-expanded={!collapsed.has(row.key)}
                    aria-label={
                      project
                        ? project.name +
                          ", " +
                          row.section +
                          ", " +
                          row.count +
                          (row.count === 1 ? " thread" : " threads")
                        : undefined
                    }
                    onClick={() => toggle(row.key)}
                    className={
                      "flex h-full w-full items-center gap-2 rounded-md pr-2 hover:bg-muted " +
                      (project
                        ? "pl-3 font-normal text-muted-foreground " +
                          (compact ? "text-[13px]" : "text-[12px]")
                        : "pl-2 font-semibold")
                    }
                  >
                    {project ? (
                      <ProjectBadge
                        projectId={project.projectId}
                        projectName={project.name}
                      />
                    ) : (
                      Icon && <Icon className={colors[row.section]} size={15} />
                    )}
                    <span
                      className={
                        project
                          ? "truncate"
                          : "truncate tracking-[1px] uppercase " +
                            (compact ? "text-[12px]" : "text-[11px]")
                      }
                    >
                      {project ? project.name : row.section}
                    </span>
                    <span className="ml-auto shrink-0 text-[11px] font-normal text-muted-foreground tabular-nums">
                      {row.count}
                    </span>
                    <ChevronRight
                      size={13}
                      className={
                        "shrink-0 text-muted-foreground " +
                        (collapsed.has(row.key) ? "" : "rotate-90")
                      }
                    />
                  </button>
                ) : (
                  <ThreadRow
                    thread={row.thread}
                    compact={compact}
                    density={density}
                    project={names.get(row.thread.projectId) ?? ""}
                    now={now}
                    active={row.thread.id === activeThreadId}
                    onNavigate={onNavigate}
                  />
                )}
              </div>
            );
          })}
        </div>
        {(!rows.length || error) && (
          <p
            role="status"
            className="px-2 py-5 text-center text-xs text-muted-foreground"
          >
            {error
              ? "Could not load threads"
              : loading
                ? "Loading threads…"
                : page?.hasNextPage
                  ? "No matches on loaded pages"
                  : archived
                    ? "No archived threads"
                    : "Inbox empty"}
          </p>
        )}
        {archived &&
          page &&
          (page.hasNextPage || page.isFetchNextPageError) && (
            <button
              disabled={page.isFetchingNextPage}
              className="min-h-11 w-full rounded-md py-3 text-xs hover:bg-muted"
              onClick={() => void page.fetchNextPage().catch(() => {})}
            >
              {page.isFetchingNextPage
                ? "Loading…"
                : page.isFetchNextPageError
                  ? "Retry loading older threads"
                  : "Load older threads"}
            </button>
          )}
      </div>
      {/* Keep the toolbar in normal flow so it reserves space after the last
          virtual row. Wide touch layouts reclaim 4px of bottom padding to
          keep 44px targets without changing the reserved scroll height. */}
      <nav
        aria-label="Inbox shortcuts"
        style={{ height: barHeight, paddingTop: barGap }}
        className={
          "sticky bottom-0 z-10 mt-auto shrink-0 bg-sidebar px-1.5 pb-2 " +
          (compact ? "" : "any-pointer-coarse:pb-1")
        }
      >
        <div className="flex h-full items-center gap-0.5 rounded-xl border bg-muted/40 p-[3px]">
          <button
            className={shortcut}
            onClick={() => (archived ? change(inbox) : open("Jump"))}
          >
            {archived ? <Inbox size={18} /> : <ChevronsUpDown size={18} />}
            {archived ? "Inbox" : "Jump"}
          </button>
          <button
            className={shortcut}
            aria-label="Search threads"
            onClick={() => open(archived ? "Archive" : "Search")}
          >
            <Search size={17} />
            Search
          </button>
          <button className={shortcut} onClick={() => open("Projects")}>
            <Folder size={18} />
            Projects
          </button>
          <button
            className={
              "flex h-full min-w-14 shrink flex-col items-center justify-center gap-0.5 rounded-lg bg-blue-200 px-1 text-[13px] leading-[18px] text-blue-950 hover:bg-blue-300 " +
              (project ? "w-[clamp(31%,112px,42%)]" : "w-[31%]")
            }
            aria-label={project ? "New thread in " + project : "New thread"}
            title={project ? "New thread in " + project : "New thread"}
            onClick={() => {
              navigate.toCompose({
                ...(projectId ? { projectId } : {}),
                focusPrompt: true,
              });
              if (compact) onNavigate();
            }}
          >
            <span className="flex items-center gap-1 font-semibold">
              <MessageCirclePlus size={16} />
              New
            </span>
            {project && (
              <span className="max-w-full truncate text-[10px] leading-[14px]">
                {project}
              </span>
            )}
          </button>
        </div>
      </nav>
      {panel && (
        <InboxSheet
          panel={panel}
          open={open}
          compact={compact}
          projects={projects}
          names={names}
          current={projectId}
          threads={threads}
          page={page}
          view={view}
          jump={jump}
          density={density}
          setDensity={chooseDensity}
          archive={(id) => change({ kind: "archive", projectId: id })}
          navigate={onNavigate}
        />
      )}
    </div>
  );
}
export default definePluginApp((app) => {
  app.slots.experimental_threadList({
    id: "inbox",
    title: "Thread Inbox",
    description:
      "Group threads by project within Waiting, Finished and Active.",
    component: Sidebar,
  });
});
