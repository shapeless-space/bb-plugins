import { useEffect, useRef, useState } from "react";
import { Archive, Folder, Settings, Search, X, ArrowRight } from "lucide-react";
import type { PluginSidebarProject as Project } from "@get-bb/plugin-sdk/app";

export function Projects({
  projects,
  current,
  close,
  archive,
  navigate,
}: {
  projects: readonly Project[];
  current: string | null;
  close: () => void;
  archive: (id?: string) => void;
  navigate: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [index, select] = useState(0);
  const matches = projects
    .filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort(
      (a, b) =>
        Number(b.id === current) - Number(a.id === current) ||
        a.name.localeCompare(b.name),
    );
  const cursor = Math.min(index, matches.length - 1);
  const chosen = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector("input")?.focus();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    chosen.current?.scrollIntoView?.({ block: "nearest" });
  }, [cursor, query]);
  const icon =
    "flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground";
  function follow(e: React.MouseEvent) {
    if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      close();
      navigate();
    }
  }
  return (
    <dialog
      ref={ref}
      aria-label="Projects"
      className="m-auto w-[min(440px,94vw)] rounded-xl border bg-popover p-0 text-sm text-popover-foreground shadow-xl backdrop:bg-black/40"
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="flex max-h-[75dvh] flex-col">
        <div className="flex items-center gap-2 border-b py-2 pl-4 pr-2">
          <Search size={16} className="text-muted-foreground" />
          <input
            type="search"
            aria-label="Search projects"
            placeholder="New thread in…"
            value={query}
            className="h-9 min-w-0 flex-1 bg-transparent text-base outline-none"
            onChange={(e) => {
              setQuery(e.target.value);
              select(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                chosen.current?.click();
              }
              if (
                (e.key === "ArrowDown" || e.key === "ArrowUp") &&
                matches.length
              ) {
                e.preventDefault();
                select(
                  (cursor + (e.key === "ArrowDown" ? 1 : -1) + matches.length) %
                    matches.length,
                );
              }
            }}
          />
          <button className={icon} onClick={close} aria-label="Close projects">
            <X size={17} />
          </button>
        </div>
        <button
          className="mx-2 mt-2 flex shrink-0 items-center gap-3 rounded-md px-2 py-3 hover:bg-muted"
          onClick={() => archive()}
        >
          <Archive size={16} />
          All archived threads
        </button>
        <div className="flex justify-between px-4 pb-1 pt-3 text-xs font-medium text-muted-foreground">
          <span>New thread in</span>
          <span>Archive</span>
        </div>
        <div className="overflow-y-auto overscroll-contain px-2 pb-2">
          {matches.map((p, i) => (
            <div key={p.id} className="flex items-center gap-1">
              <a
                ref={i === cursor ? chosen : null}
                href={p.href}
                onClick={follow}
                aria-label={"New thread in " + p.name}
                className={
                  "flex h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-2 hover:bg-muted " +
                  (i === cursor ? "bg-muted font-medium" : "")
                }
              >
                <Folder size={15} className="shrink-0 text-muted-foreground" />
                <span className="truncate">{p.name}</span>
                {i === cursor && (
                  <ArrowRight className="ml-auto shrink-0" size={14} />
                )}
              </a>
              {p.settingsHref && (
                <a
                  href={p.settingsHref}
                  onClick={follow}
                  className={icon}
                  aria-label={"Settings for " + p.name}
                  title="Project settings"
                >
                  <Settings size={15} />
                </a>
              )}
              <button
                className={icon}
                aria-label={"Archive for " + p.name}
                title={"View archive for " + p.name}
                onClick={() => archive(p.id)}
              >
                <Archive size={16} />
              </button>
            </div>
          ))}
          {!matches.length && (
            <p className="p-4 text-center text-muted-foreground">
              No matching projects
            </p>
          )}
        </div>
      </div>
    </dialog>
  );
}
