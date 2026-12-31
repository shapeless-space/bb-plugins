import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Archive, ArrowRight, Check, Search, Settings, X } from "lucide-react";
import type { PluginSidebarThreadsState } from "@get-bb/plugin-sdk/app";
import {
  matchingThreads,
  sections,
  sectionFor,
  timestamp,
  type View,
  type Section,
} from "./model";
import { ProjectBadge, icons, colors } from "./headers";

const tabs = ["Projects", "Search", "Archive"] as const;
export type Panel = (typeof tabs)[number] | "Settings" | "Jump";
export type Density = "Compact" | "Comfortable";
type Props = {
  panel: Panel;
  open: (panel: Panel | null) => void;
  compact: boolean;
  names: ReadonlyMap<string, string>;
  projects: PluginSidebarThreadsState["projects"];
  threads: PluginSidebarThreadsState["threads"];
  page: PluginSidebarThreadsState["experimental_archived"];
  current: string | null;
  view: View;
  density: Density;
  setDensity: (density: Density) => void;
  jump: (section: Section) => void;
  archive: (projectId?: string) => void;
  navigate: () => void;
};

// The layout viewport on iOS extends underneath the software keyboard.
// A top-layer dialog can follow the visible viewport even inside BB's drawer.
function useViewport(compact: boolean) {
  const [viewport, setViewport] = useState({
    height: window.innerHeight,
    top: 0,
    typing: false,
  });
  useLayoutEffect(() => {
    if (!compact) {
      setViewport({ height: window.innerHeight, top: 0, typing: false });
      return;
    }
    const v = window.visualViewport;
    function resize() {
      const height = v?.height ?? window.innerHeight;
      setViewport({
        height,
        top: v?.offsetTop ?? 0,
        typing: window.innerHeight - height > 110,
      });
    }
    resize();
    window.addEventListener("resize", resize);
    v?.addEventListener("resize", resize);
    v?.addEventListener("scroll", resize);
    return () => {
      window.removeEventListener("resize", resize);
      v?.removeEventListener("resize", resize);
      v?.removeEventListener("scroll", resize);
    };
  }, [compact]);
  return viewport;
}

const row =
  "flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-muted";
export function InboxSheet({
  panel,
  open,
  compact,
  names,
  projects,
  threads,
  page,
  current,
  view,
  density,
  setDensity,
  jump,
  archive,
  navigate,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const chosen = useRef<HTMLAnchorElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [index, select] = useState(0);
  const [keyboard, setKeyboard] = useState(false);
  const [limit, setLimit] = useState(40);
  const [stopped, setStopped] = useState(false);
  const viewport = useViewport(compact);
  const picking = panel === "Projects";
  const archived = panel === "Archive";
  const searchable = picking || archived || panel === "Search";
  const scope =
    archived && view.kind === "archive" ? view.projectId : undefined;
  const matches = picking
    ? projects
        .filter((p) =>
          p.name.toLowerCase().includes(query.trim().toLowerCase()),
        )
        .sort(
          (a, b) =>
            Number(b.id === current) - Number(a.id === current) ||
            a.name.localeCompare(b.name),
        )
    : [];
  const hits =
    searchable && !picking
      ? matchingThreads(
          threads,
          names,
          archived ? { kind: "archive", projectId: scope } : { kind: "inbox" },
          query,
        ).sort((a, b) => timestamp(b) - timestamp(a))
      : [];
  const count = matches.length + hits.length;
  const showCursor = !compact || keyboard;
  const cursor = Math.min(index, count - 1);
  const close = () => open(null);
  function reset(text: string) {
    setQuery(text);
    select(0);
    setKeyboard(false);
    setLimit(40);
    setStopped(false);
    if (results.current) results.current.scrollTop = 0;
  }
  function follow(e: React.MouseEvent) {
    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      close();
      navigate();
    }
  }
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.focus({ preventScroll: true });
    return () => el.close();
  }, []);
  useLayoutEffect(() => {
    if (panel === "Search" || (!compact && searchable))
      input.current?.focus({ preventScroll: true });
  }, [panel, compact, searchable]);
  useLayoutEffect(() => {
    chosen.current?.scrollIntoView?.({ block: "nearest" });
  }, [cursor, query]);
  // BB pages archives across all projects. Search successive pages only for
  // an explicit query, and stop when the sheet closes or the query changes.
  const scanning =
    archived &&
    !!query.trim() &&
    !stopped &&
    page?.status === "ready" &&
    page.hasNextPage &&
    !page.isFetchNextPageError;
  useEffect(() => {
    if (!scanning || !page || page.isFetchingNextPage) return;
    const timer = window.setTimeout(() => {
      void page.fetchNextPage().catch(() => setStopped(true));
    }, 350);
    return () => window.clearTimeout(timer);
  }, [scanning, query, page]);
  const title = picking
    ? "New thread in"
    : archived
      ? scope
        ? (names.get(scope) ?? "Project") + " archive"
        : "Archived threads"
      : panel === "Search"
        ? "Find a thread"
        : panel === "Jump"
          ? "Jump to status"
          : "Inbox settings";
  return (
    <dialog
      ref={dialog}
      tabIndex={-1}
      aria-label={title}
      className={
        compact
          ? "fixed m-0 max-h-none w-full max-w-none border-none bg-transparent p-0 text-popover-foreground outline-none backdrop:bg-black/50"
          : "m-auto w-[min(460px,94vw)] rounded-xl border bg-popover p-0 text-sm text-popover-foreground shadow-xl outline-none backdrop:bg-black/40"
      }
      style={
        compact
          ? { top: viewport.top, height: viewport.height, bottom: "auto" }
          : undefined
      }
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close();
      }}
    >
      <div
        className={
          "flex flex-col bg-popover px-3 pt-2 text-sm " +
          (compact
            ? "absolute inset-x-0 bottom-0 rounded-t-2xl"
            : "max-h-[75dvh]")
        }
        style={{
          maxHeight: compact
            ? viewport.typing
              ? "95%"
              : "min(100%, max(60dvh,390px))"
            : undefined,
          paddingBottom:
            compact && !viewport.typing
              ? "max(12px,env(safe-area-inset-bottom))"
              : 10,
        }}
      >
        <div className="mb-1 flex shrink-0 items-center gap-2 pl-2">
          <strong className="min-w-0 flex-1 truncate text-base font-semibold">
            {title}
          </strong>
          <button
            aria-label="Close"
            className="flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-muted"
            onClick={close}
          >
            <X size={18} />
          </button>
        </div>
        {searchable && (
          <>
            {!viewport.typing && (
              <div className="mb-2 flex shrink-0 rounded-xl bg-muted p-1">
                {tabs.map((t) => (
                  <button
                    key={t}
                    aria-pressed={t === panel}
                    onClick={() => {
                      reset("");
                      open(t);
                    }}
                    className={
                      "min-h-11 flex-1 rounded-lg font-medium " +
                      (t === panel
                        ? "bg-background shadow-sm"
                        : "text-muted-foreground")
                    }
                  >
                    {t}
                  </button>
                ))}
              </div>
            )}
            <div className="mb-1 flex shrink-0 items-center gap-2 rounded-lg border px-3 focus-within:border-ring">
              <Search size={16} className="shrink-0 text-muted-foreground" />
              <input
                ref={input}
                type="search"
                autoCapitalize="none"
                autoCorrect="off"
                aria-label={picking ? "Search projects" : "Filter threads"}
                enterKeyHint="go"
                placeholder={picking ? "Search projects" : "Thread or project…"}
                className="h-11 min-w-0 flex-1 bg-transparent text-base outline-none"
                value={query}
                onChange={(e) => reset(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    chosen.current?.click();
                  }
                  if (count && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                    e.preventDefault();
                    const next =
                      (cursor + (e.key === "ArrowDown" ? 1 : -1) + count) %
                      count;
                    setLimit((n) => Math.max(n, next + 1));
                    setKeyboard(true);
                    select(next);
                  }
                }}
              />
            </div>
          </>
        )}
        <div
          ref={results}
          className="min-h-0 overflow-y-auto overscroll-contain"
        >
          {panel === "Settings" && (
            <>
              <h3 className="p-2 text-xs font-medium text-muted-foreground">
                Thread size on this device
              </h3>
              {(["Compact", "Comfortable"] as const).map((d) => (
                <button
                  key={d}
                  aria-pressed={density === d}
                  className={row}
                  onClick={() => setDensity(d)}
                >
                  {d}
                  {density === d && <Check className="ml-auto" size={16} />}
                </button>
              ))}
              <h3 className="p-2 text-xs font-medium text-muted-foreground">
                Project settings
              </h3>
              {projects
                .filter((p) => p.settingsHref)
                .map((p) => (
                  <a
                    className={row}
                    key={p.id}
                    href={p.settingsHref}
                    onClick={follow}
                  >
                    <Settings size={16} />
                    {p.name}
                  </a>
                ))}
            </>
          )}
          {panel === "Jump" &&
            !threads.some((t) => !t.isArchived && !t.isHidden) && (
              <p className="p-3 text-muted-foreground">Inbox empty</p>
            )}
          {panel === "Jump" &&
            sections.map((s) => {
              const n = threads.filter(
                (t) => !t.isHidden && !t.isArchived && sectionFor(t) === s,
              ).length;
              const Icon = icons[s];
              return (
                n > 0 && (
                  <button
                    key={s}
                    className={row}
                    aria-label={"Jump to " + s}
                    onClick={() => jump(s)}
                  >
                    <Icon size={18} className={colors[s]} />
                    {s}
                    <span className="text-muted-foreground">{n}</span>
                    <ArrowRight className="ml-auto" size={16} />
                  </button>
                )
              );
            })}
          {panel === "Jump" && (
            <button
              className={row + " border-t text-muted-foreground"}
              onClick={() => open("Settings")}
            >
              <Settings size={16} />
              Thread size<span className="ml-auto text-xs">{density}</span>
            </button>
          )}
          {(picking || archived) && !query && (
            <button className={row} onClick={() => archive()}>
              <Archive size={16} />
              All archived threads
            </button>
          )}
          {matches.map((p, i) => (
            <div key={p.id} className="flex items-center gap-1">
              <a
                ref={i === cursor ? chosen : null}
                href={p.href}
                onClick={follow}
                aria-label={"New thread in " + p.name}
                className={
                  "flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 hover:bg-muted " +
                  (i === cursor && showCursor ? "bg-muted font-medium" : "")
                }
              >
                <ProjectBadge projectId={p.id} projectName={p.name} />
                <span className="truncate">{p.name}</span>
                {p.id === current && <Check size={14} className="shrink-0" />}
              </a>
              <button
                className="flex min-h-11 shrink-0 items-center gap-1 rounded-lg px-2 text-xs text-muted-foreground hover:bg-muted"
                aria-label={"Archive for " + p.name}
                onClick={() => archive(p.id)}
              >
                <Archive size={15} />
                Archive
              </button>
            </div>
          ))}
          {hits.slice(0, limit).map((t, i) => {
            const s = sectionFor(t),
              Icon = archived ? Archive : icons[s];
            return (
              <a
                key={t.id}
                ref={i === cursor ? chosen : null}
                href={t.href}
                onClick={follow}
                className={row + (i === cursor && showCursor ? " bg-muted" : "")}
              >
                <Icon
                  size={16}
                  className={
                    "shrink-0 " +
                    (archived ? "text-muted-foreground" : colors[s])
                  }
                />
                <span className="min-w-0">
                  <span className="line-clamp-2 break-words">
                    {t.displayTitle}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {names.get(t.projectId)}
                  </span>
                </span>
              </a>
            );
          })}
          {hits.length > limit && (
            <button className={row} onClick={() => setLimit(limit + 40)}>
              Show more matches
            </button>
          )}
          {archived && page?.status === "error" ? (
            <p role="status">Could not load archived threads</p>
          ) : (
            searchable &&
            !count && (
              <p
                role="status"
                className="p-4 text-center text-muted-foreground"
              >
                {archived && page?.status === "loading"
                  ? "Loading…"
                  : archived && page?.hasNextPage
                    ? "No matches on loaded pages"
                    : "No matches"}
              </p>
            )
          )}
          {archived &&
            page &&
            (page.hasNextPage || page.isFetchNextPageError) &&
            !scanning && (
              <button
                className={row}
                disabled={page.isFetchingNextPage}
                onClick={() => {
                  setStopped(false);
                  void page.fetchNextPage().catch(() => setStopped(true));
                }}
              >
                {page.isFetchNextPageError
                  ? "Retry loading older threads"
                  : "Load older threads"}
              </button>
            )}
        </div>
        {scanning && (
          <button
            className="min-h-11 shrink-0 text-xs"
            onClick={() => setStopped(true)}
          >
            Searching older threads… Stop
          </button>
        )}
      </div>
    </dialog>
  );
}
