import { useState, useEffect, useMemo, useRef } from "react";
import {
  definePluginApp,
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
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Pin,
  ArrowLeft,
  FolderClosed,
  Search,
  X,
  CircleCheck,
  Clock3,
  Activity,
  CircleAlert,
  Layers,
} from "lucide-react";
import { Projects } from "./projects";
import {
  age,
  backgroundWork,
  buildRows,
  sectionFor,
  timestamp,
  type View,
} from "./model";

const icons = { Waiting: Clock3, Active: Activity, Finished: CircleCheck };
const colors = {
  Waiting: "text-amber-600 dark:text-amber-400",
  Active: "text-blue-600 dark:text-blue-400",
  Finished: "text-emerald-600 dark:text-emerald-400",
};
const tool =
  "flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground";

// Project Badges owns the portal and its live style subscription. Re-announce
// mounted project headings if it loads after the inbox or reloads while the list is open.
function ProjectBadge({
  projectId,
  projectName,
}: {
  projectId: string;
  projectName: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const doc = element.ownerDocument;
    const detail = { element, projectId, projectName };
    function mount() {
      doc.dispatchEvent(new CustomEvent("project-badges:mount", { detail }));
    }
    doc.addEventListener("project-badges:ready", mount);
    mount();
    return () => {
      doc.removeEventListener("project-badges:ready", mount);
      doc.dispatchEvent(new CustomEvent("project-badges:unmount", { detail }));
    };
  }, [projectId, projectName]);
  return (
    <>
      <span
        ref={ref}
        aria-hidden="true"
        className="peer inline-flex shrink-0 items-center empty:hidden"
      />
      <FolderClosed
        size={16}
        aria-hidden="true"
        className="hidden shrink-0 peer-empty:block"
      />
    </>
  );
}

function ThreadRow({
  thread: t,
  active,
  project,
  now,
  onNavigate,
}: {
  thread: Thread;
  active: boolean;
  project: string;
  now: number;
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
  const background = backgroundWork(t.activity);
  const finishedWithWork =
    background && !t.isArchived && sectionFor(t) === "Finished";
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
      className={
        "group flex h-full items-center rounded-md " +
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
          title={label}
          className={
            "flex h-full min-w-0 flex-1 items-center gap-1.5 " +
            (t.isArchived ? "pl-2 " : "pl-6 ") +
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
          <span className="min-w-0 flex-1 truncate">
            <ThreadTitle threadId={t.id} />
          </span>
          {background && (
            <span
              title={background.label}
              aria-label={background.label}
              role="img"
              className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1 text-[11px] font-medium tabular-nums text-muted-foreground"
            >
              <Layers size={13} aria-hidden="true" />
              {background.count}
            </span>
          )}
          <span className="shrink-0 text-[11px] font-normal tabular-nums text-muted-foreground">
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
              " flex h-full w-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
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
type ComposeTarget = { projectId: string | null; closeDrawer?: () => void };
type Footer = { target?: ComposeTarget };
const activeOnly = ["active"] as const,
  withArchive = ["active", "archived"] as const;
function Sidebar({
  footer,
  activeThreadId,
  activeProjectId,
  isCompactViewport,
  onNavigate,
  experimental_scrollElement: scroll,
}: PluginThreadListProps & { footer: Footer }) {
  const [view, setView] = useState<View>(inbox);
  const [picker, open] = useState(false);
  const [query, search] = useState<string | null>(null);
  const [collapsed, collapse] = useState(new Set<string>());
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
    experimental_lifecycles: archived ? withArchive : activeOnly,
  });
  const names = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );
  const rows = useMemo(
    () => buildRows(threads, names, view, query ?? "", collapsed),
    [threads, names, view, query, collapsed],
  );
  const compact = isCompactViewport;
  const height = compact ? 48 : 36;
  // Footer actions have their own navigation context. Only the mounted list
  // knows the archive selection and how to dismiss the phone drawer.
  const projectId = (archived && view.projectId) || activeProjectId;
  useEffect(() => {
    const target = { projectId, closeDrawer: compact ? onNavigate : undefined };
    footer.target = target;
    return () => {
      if (footer.target === target) delete footer.target;
    };
  }, [footer, projectId, compact, onNavigate]);
  const list = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll,
    estimateSize: () => height,
    getItemKey: (i) => {
      const r = rows[i];
      return "thread" in r ? r.thread.id : r.key;
    },
    overscan: 8,
    scrollMargin: height,
  });
  const previous = useRef<string | null>(null);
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
  function change(next: View) {
    setView(next);
    open(false);
    search(null);
    scroll.scrollTop = 0;
  }
  function toggle(key: string) {
    collapse((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }
  const loading = status === "loading" || page?.status === "loading";
  const error = status === "error" || page?.status === "error";
  const title = archived && view.projectId ? names.get(view.projectId) : null;
  return (
    <div className="mx-2 text-sm">
      <div className="flex items-center gap-1" style={{ height }}>
        {archived && (
          <button
            className={tool}
            aria-label="Back to inbox"
            onClick={() => change(inbox)}
          >
            <ArrowLeft size={16} />
          </button>
        )}
        {query === null ? (
          <>
            <button
              className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2 font-medium hover:bg-muted"
              aria-haspopup="dialog"
              onClick={() => open(true)}
            >
              <FolderClosed
                size={15}
                className="shrink-0 text-muted-foreground"
              />
              <span className="truncate">
                {archived
                  ? title
                    ? title + " archive"
                    : "All archives"
                  : "Projects"}
              </span>
              <ChevronDown size={13} />
            </button>
            <button
              className={tool}
              aria-label="Search threads"
              onClick={() => search("")}
            >
              <Search size={16} />
            </button>
          </>
        ) : (
          <>
            <input
              autoFocus
              type="search"
              value={query}
              placeholder={
                archived ? "Search loaded archive…" : "Thread or project…"
              }
              aria-label="Filter threads"
              className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2"
              onKeyDown={(e) => {
                if (e.key === "Escape") search(null);
              }}
              onChange={(e) => {
                search(e.target.value);
                scroll.scrollTop = 0;
              }}
            />
            <button
              className={tool}
              onClick={() => search(null)}
              aria-label="Close search"
            >
              <X size={15} />
            </button>
          </>
        )}
      </div>
      {picker && (
        <Projects
          projects={projects}
          current={activeProjectId}
          close={() => open(false)}
          archive={(projectId) => change({ kind: "archive", projectId })}
          navigate={onNavigate}
        />
      )}
      <div className="relative" style={{ height: list.getTotalSize() }}>
        {list.getVirtualItems().map((item) => {
          const row = rows[item.index];
          const project = "projectId" in row ? row : null;
          const Icon = "section" in row ? icons[row.section] : null;
          return (
            <div
              key={item.key}
              className="absolute inset-x-0 top-0 py-px"
              style={{
                height: item.size,
                transform: "translateY(" + (item.start - height) + "px)",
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
                    "flex h-full w-full items-center gap-2 rounded-md pr-2 text-xs font-medium text-muted-foreground hover:bg-muted " +
                    (project ? "pl-5" : "pl-2")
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
                  <span className="truncate">
                    {project ? project.name : row.section}
                  </span>
                  <span className="shrink-0 tabular-nums">{row.count}</span>
                  <ChevronRight
                    size={13}
                    className={
                      "ml-auto shrink-0 " +
                      (collapsed.has(row.key) ? "" : "rotate-90")
                    }
                  />
                </button>
              ) : (
                <ThreadRow
                  thread={row.thread}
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
                : query
                  ? "No matching threads"
                  : archived
                    ? "No archived threads"
                    : "Inbox empty"}
        </p>
      )}
      {page && (page.hasNextPage || page.isFetchNextPageError) && (
        <button
          disabled={page.isFetchingNextPage}
          className="w-full rounded-md py-3 text-xs hover:bg-muted"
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
  );
}
export default definePluginApp((app) => {
  const footer: Footer = {};
  app.experimental_sidebarFooter.register({
    id: "new-thread",
    kind: "action",
    icon: "MessageCirclePlus",
    label: "New thread",
    onActivate({ navigate }) {
      const target = footer.target;
      navigate.toCompose({
        ...(target?.projectId ? { projectId: target.projectId } : {}),
        focusPrompt: true,
      });
      target?.closeDrawer?.();
    },
  });
  app.slots.experimental_threadList({
    id: "inbox",
    title: "Thread Inbox",
    description:
      "Group threads by project within Waiting, Finished and Active.",
    component: (props) => <Sidebar {...props} footer={footer} />,
  });
});
