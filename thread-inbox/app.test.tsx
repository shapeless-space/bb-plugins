// @vitest-environment jsdom
import { createElement } from "react";
import { act, fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { it, expect, vi, afterEach, beforeAll, onTestFinished } from "vitest";
import { sectionFor, buildRows, age } from "./model";
import type {
  PluginSidebarThread as Thread,
  PluginSidebarThreadsState,
} from "@get-bb/plugin-sdk/app";

const projects = ["HomeKit", "Music"].map((name) => ({
  name,
  id: name,
  href: "/new/" + name,
  settingsHref: "/settings/" + name,
  isPersonal: false,
}));
function thread(id: string, extra: Partial<Thread> = {}): Thread {
  return {
    id,
    projectId: "HomeKit",
    href: "/threads/" + id,
    displayTitle: id,
    title: id,
    indicator: "none",
    status: "idle",
    runtimeStatus: "idle",
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
    },
    createdAt: 10000,
    experimental_statusChangedAt: 20000,
    isPinned: false,
    isHidden: false,
    isArchived: false,
    ...extra,
  } as Thread;
}
const threads = [
  thread("Read logs"),
  thread("Bake", {
    status: "active",
    runtimeStatus: "active",
    indicator: "runtime",
    projectId: "Music",
  }),
  thread("Confirm", {
    status: "active",
    hasPendingInteraction: true,
    indicator: "waiting-for-input",
  }),
  thread("Hidden", { isHidden: true }),
  thread("Old", { isArchived: true, archivedAt: 90000 }),
  thread("Older", { projectId: "Music", isArchived: true, archivedAt: 80000 }),
];
it("prioritises input and failures over running work", () => {
  for (const state of [
    { hasPendingInteraction: true },
    { queuedWork: "failed" },
    { runtimeStatus: "waiting-for-host" },
    { status: "error" },
    { status: "pending" },
  ] as const) {
    expect(sectionFor(thread("t", { status: "active", ...state }))).toBe(
      "Waiting",
    );
  }
  expect(sectionFor(thread("t", { runtimeStatus: "provisioning" }))).toBe(
    "Active",
  );
  expect(sectionFor(thread("t", { queuedWork: "waiting" }))).toBe("Waiting");
  expect(sectionFor(threads[0])).toBe("Finished");
  expect(age(0, 3600000)).toBe("1h");
});
it("groups by status then project and sorts pins before recent changes", () => {
  const rows = buildRows(
    [
      ...threads,
      thread("Other project", {
        projectId: "Music",
        experimental_statusChangedAt: 90000,
      }),
      thread("Pinned", { isPinned: true }),
      thread("Newer", { experimental_statusChangedAt: 80000 }),
    ],
    new Map(projects.map((p) => [p.id, p.name])),
    { kind: "inbox" },
    "",
    new Set(),
  );
  expect(
    rows.map((r) =>
      "thread" in r ? r.thread.id : "projectId" in r ? r.projectId : r.section,
    ),
  ).toEqual([
    "Waiting",
    "HomeKit",
    "Confirm",
    "Finished",
    "HomeKit",
    "Pinned",
    "Newer",
    "Read logs",
    "Music",
    "Other project",
    "Active",
    "Music",
    "Bake",
  ]);
});
it("uses display names, keeps duplicate names distinct and leaves archives newest first", () => {
  const names = new Map([
    ["a", "Zoom"],
    ["b", "App 10"],
    ["c", "app 2"],
    ["d", "Zoom"],
  ]);
  const items = [
    thread("Alpha", { projectId: "a" }),
    thread("Delta", { projectId: "d" }),
    thread("Alpha2", { projectId: "a" }),
    thread("Ten", { projectId: "b" }),
    thread("Two", { projectId: "c" }),
    thread("Missing", { projectId: "missing" }),
  ];
  const rows = buildRows(items, names, { kind: "inbox" }, "", new Set());
  expect(
    rows.map((r) =>
      "thread" in r ? r.thread.id : "projectId" in r ? r.projectId : r.section,
    ),
  ).toEqual([
    "Finished",
    "c",
    "Two",
    "b",
    "Ten",
    "a",
    "Alpha",
    "Alpha2",
    "d",
    "Delta",
    "missing",
    "Missing",
  ]);
  const archived = items.map((t, i) => ({
    ...t,
    isArchived: true,
    archivedAt: i + 1,
  }));
  expect(
    buildRows(archived, names, { kind: "archive" }, "", new Set()),
  ).toEqual([...archived].reverse().map((thread) => ({ thread })));
});
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
    this.querySelector<HTMLElement>("button, input, a")?.focus();
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function mount(
  isCompactViewport = false,
  items = threads,
  archivePage: PluginSidebarThreadsState["experimental_archived"] = null,
  sidebarShortcuts?: Record<
    string,
    { label: string; ariaKeyshortcuts: string }
  >,
  sidebarProjects = projects,
) {
  const app = await loadPluginApp(() => import("./app"));
  const scroll = document.createElement("div");
  Object.defineProperties(scroll, {
    clientHeight: { value: 600 },
    clientWidth: { value: 280 },
  });
  const onNavigate = vi.fn();
  const props = {
    activeProjectId: "Music",
    activeThreadId: null,
    onNavigate,
    isCompactViewport,
    experimental_scrollElement: scroll,
  };
  const registration = app.threadLists[0];
  const slot = renderSlot(registration, props, {
    sidebarShortcuts,
    sidebarThreads: {
      projects: sidebarProjects,
      threads: items,
      experimental_archived: archivePage,
    },
  });
  function activate(activeThreadId: string) {
    slot.rerender(
      createElement(registration.component, { ...props, activeThreadId }),
    );
  }
  return { slot, onNavigate, app, scroll, activate };
}
it("collapses projects independently per status and searches by project", async () => {
  const { slot } = await mount();
  try {
    const group = await slot.findByRole("button", {
      name: "HomeKit, Finished, 1 thread",
    });
    expect(slot.getAllByText("HomeKit")).toHaveLength(2);
    fireEvent.click(group);
    expect(group.getAttribute("aria-expanded")).toBe("false");
    expect(slot.queryByTitle(/Read logs/)).toBeNull();
    expect(slot.getByTitle(/Confirm/)).toBeTruthy();
    fireEvent.click(slot.getByText("Finished"));
    fireEvent.click(slot.getByText("Finished"));
    expect(slot.queryByTitle(/Read logs/)).toBeNull();
    fireEvent.click(
      slot.getByRole("button", { name: "HomeKit, Finished, 1 thread" }),
    );
    expect(slot.getByTitle(/Read logs/)).toBeTruthy();
    expect(slot.queryByTitle(/Hidden|Old/)).toBeNull();
    await slot.findByTitle(/Bake/);
    fireEvent.click(slot.getByText("Active"));
    expect(slot.queryByTitle(/Bake/)).toBeNull();
    fireEvent.click(slot.getByText("Active"));
    fireEvent.click(slot.getByLabelText("Search threads"));
    fireEvent.change(slot.getByLabelText("Filter threads"), {
      target: { value: "muSIc" },
    });
    const results = slot.getByRole("dialog");
    expect(results.textContent).not.toContain("Read logs");
    expect(results.textContent).toContain("Music");
    expect(results.querySelector("a")?.getAttribute("href")).toBe(
      "/threads/Bake",
    );
  } finally {
    slot.lifecycle.unmount();
  }
});
it("opens the chosen project composer from the keyboard without submitting", async () => {
  const { slot, onNavigate } = await mount();
  try {
    fireEvent.click(slot.getByText("Projects"));
    const input = slot.getByLabelText("Search projects");
    expect(document.activeElement).toBe(input);
    const link = slot.getByLabelText("New thread in HomeKit");
    const click = vi.fn((e: Event) => e.preventDefault());
    link.addEventListener("click", click);
    fireEvent.change(input, { target: { value: "home" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(click).toHaveBeenCalledOnce();
    expect(link.getAttribute("href")).toBe("/new/HomeKit");
    expect(onNavigate).toHaveBeenCalledOnce();
  } finally {
    slot.lifecycle.unmount();
  }
});
it("switches between one project archive, all archives, and the inbox", async () => {
  const { slot } = await mount();
  try {
    fireEvent.click(slot.getByText("Projects"));
    fireEvent.click(slot.getByLabelText("Archive for HomeKit"));
    await waitFor(() => expect(slot.getByTitle(/HomeKit · Old/)).toBeTruthy());
    expect(slot.queryByTitle(/Older|Read logs/)).toBeNull();
    fireEvent.click(slot.getByText("HomeKit archive"));
    fireEvent.click(slot.getByText("All archived threads"));
    expect(slot.getByTitle(/Older/)).toBeTruthy();
    fireEvent.click(slot.getByLabelText("Back to inbox"));
    expect(slot.queryByTitle(/Old/)).toBeNull();
    expect(slot.getByTitle(/Read logs/)).toBeTruthy();
  } finally {
    slot.lifecycle.unmount();
  }
});

it("mounts badges once per visible project header and never on thread or archive rows", async () => {
  const { slot } = await mount(true, [...threads, thread("Another")]);
  const targets = new Map<HTMLSpanElement, string>();
  function attach(event: Event) {
    const { element, projectId, projectName } = (event as CustomEvent).detail;
    targets.set(element, projectId);
    element.textContent = projectName.slice(0, 2);
  }
  function detach(event: Event) {
    targets.delete((event as CustomEvent).detail.element);
  }
  document.addEventListener("project-badges:mount", attach);
  document.addEventListener("project-badges:unmount", detach);
  try {
    const link = await slot.findByTitle(/Bake/);
    expect(link.querySelector("span.empty\\:hidden")).toBeNull();
    const group = slot.getByRole("button", { name: "Music, Active, 1 thread" });
    const host = group.querySelector<HTMLSpanElement>("span.empty\\:hidden")!;
    expect(group.querySelector(".lucide-folder-closed")).toBeTruthy();
    expect(
      slot.getByRole("button", { name: "HomeKit, Finished, 2 threads" }),
    ).toBeTruthy();
    expect(host.childNodes.length).toBe(0);
    document.dispatchEvent(new Event("project-badges:ready"));
    expect(targets.size).toBe(3);
    expect(targets.get(host)).toBe("Music");
    expect(host.textContent).toBe("Mu");
    expect(group.textContent).toMatch(/^MuMusic/);
    fireEvent.click(slot.getByText("Active"));
    expect(targets.has(host)).toBe(false);
    fireEvent.click(slot.getByText("Projects"));
    fireEvent.click(slot.getByLabelText("Archive for HomeKit"));
    await slot.findByTitle(/HomeKit · Old/);
    expect(targets.size).toBe(0);
  } finally {
    slot.lifecycle.unmount();
    document.dispatchEvent(new Event("project-badges:ready"));
    document.removeEventListener("project-badges:mount", attach);
    document.removeEventListener("project-badges:unmount", detach);
  }
  expect(targets.size).toBe(0);
});

it.each([false, true])(
  "keeps one toolbar and composes in the displayed project (compact %s)",
  async (compact) => {
    const { slot, onNavigate, scroll } = await mount(compact);
    try {
      const toolbar = slot.getByRole("navigation", { name: "Inbox shortcuts" });
      expect(toolbar.classList.contains("sticky")).toBe(true);
      expect(slot.getByLabelText("New thread in Music").textContent).toContain(
        "Music",
      );
      scroll.scrollTop = 95;
      fireEvent.click(slot.getByText("Projects"));
      fireEvent.click(slot.getByLabelText("Archive for HomeKit"));
      expect(scroll.scrollTop).toBe(0);
      fireEvent.click(slot.getByLabelText("New thread in HomeKit"));
      expect(slot.navigateCalls.at(-1)).toMatchObject({
        method: "toCompose",
        options: { projectId: "HomeKit", focusPrompt: true },
      });
      expect(onNavigate).toHaveBeenCalledTimes(compact ? 1 : 0);
      fireEvent.click(slot.getByText("Inbox"));
      expect(scroll.scrollTop).toBe(95);
      fireEvent.click(slot.getByLabelText("New thread in Music"));
      expect(slot.navigateCalls.at(-1)).toMatchObject({
        method: "toCompose",
        options: { projectId: "Music", focusPrompt: true },
      });
    } finally {
      slot.lifecycle.unmount();
    }
  },
);
it("reveals matches inside collapsed groups without changing their state", async () => {
  const { slot } = await mount(true);
  try {
    fireEvent.click(slot.getByText("Finished"));
    expect(slot.queryByTitle(/Read logs/)).toBeNull();
    fireEvent.click(slot.getByLabelText("Search threads"));
    fireEvent.change(slot.getByLabelText("Filter threads"), {
      target: { value: "read" },
    });
    expect(
      slot.getByRole("dialog").querySelector("a")?.getAttribute("href"),
    ).toBe("/threads/Read logs");
    fireEvent.click(slot.getByLabelText("Close"));
    expect(slot.queryByTitle(/Read logs/)).toBeNull();
  } finally {
    slot.lifecycle.unmount();
  }
});
it("keeps an explicit jump at the heading when it reveals the active thread", async () => {
  const items = Array.from({ length: 40 }, (_, i) => thread("Task " + i));
  const { slot, scroll, activate } = await mount(true, items);
  try {
    Object.defineProperty(scroll, "scrollHeight", { value: 2000 });
    scroll.scrollTo = vi.fn();
    fireEvent.click(slot.getByText("Finished"));
    activate("Task 39");
    fireEvent.click(slot.getByText("Jump"));
    fireEvent.click(slot.getByLabelText("Jump to Finished"));
    expect(scroll.scrollTop).toBe(44);
    expect(scroll.scrollTo).not.toHaveBeenCalled();
    activate("Task 38");
    expect(scroll.scrollTo).toHaveBeenCalled();
  } finally {
    slot.lifecycle.unmount();
  }
});
it("jumps into a folded project and section, leaving other sections folded", async () => {
  const { slot } = await mount(true);
  try {
    fireEvent.click(slot.getByLabelText("Music, Active, 1 thread"));
    fireEvent.click(slot.getByText("Active"));
    fireEvent.click(slot.getByText("Finished"));
    fireEvent.click(slot.getByText("Jump"));
    fireEvent.click(slot.getByLabelText("Jump to Active"));
    expect(slot.getByTitle(/Bake/)).toBeTruthy();
    expect(slot.queryByTitle(/Read logs/)).toBeNull();
  } finally {
    slot.lifecycle.unmount();
  }
});
it("keeps the keyboard closed on mobile and lets a project search pick the second result", async () => {
  const { slot } = await mount(true);
  try {
    fireEvent.click(slot.getByText("Projects"));
    const dialog = slot.getByRole("dialog");
    const input = slot.getByLabelText("Search projects");
    expect(document.activeElement).toBe(dialog);
    expect(document.activeElement).not.toBe(slot.getByLabelText("Close"));
    expect(document.activeElement).not.toBe(input);
    const link = dialog.querySelector('a[href="/new/HomeKit"]')!;
    const hit = vi.fn((e: Event) => e.preventDefault());
    link.addEventListener("click", hit);
    expect(link.classList.contains("bg-muted")).toBe(false);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(link.classList.contains("bg-muted")).toBe(true);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(hit).toHaveBeenCalledOnce();
  } finally {
    slot.lifecycle.unmount();
  }
});
it("defaults to compact and restores a density choice on remount", async () => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  const { slot } = await mount(true);
  try {
    fireEvent.click(slot.getByLabelText("Inbox settings"));
    expect(slot.getByText("Compact").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(slot.getByText("Comfortable"));
  } finally {
    slot.lifecycle.unmount();
  }
  const next = await mount(true);
  try {
    fireEvent.click(next.slot.getByLabelText("Inbox settings"));
    expect(
      next.slot.getByText("Comfortable").getAttribute("aria-pressed"),
    ).toBe("true");
  } finally {
    next.slot.lifecycle.unmount();
  }
});
it.each(["backgroundCommands", "backgroundAgents", "workflows"] as const)(
  "keeps %s separate from agent status",
  (kind) => {
    const activity = { ...threads[0].activity, [kind]: 2 };
    expect(sectionFor(thread("idle", { activity }))).toBe("Finished");
    expect(
      sectionFor(
        thread("running", {
          activity,
          status: "active",
          runtimeStatus: "active",
        }),
      ),
    ).toBe("Active");
    expect(
      sectionFor(thread("input", { activity, hasPendingInteraction: true })),
    ).toBe("Waiting");
    expect(
      sectionFor(thread("queued", { activity, queuedWork: "waiting" })),
    ).toBe("Waiting");
  },
);
it("uses the activity icon only for running agents", async () => {
  const { slot } = await mount(false, [
    ...threads,
    thread("Offline", {
      status: "active",
      runtimeStatus: "waiting-for-host",
      indicator: "runtime",
    }),
    thread("Failed", { status: "error", indicator: "runtime" }),
  ]);
  try {
    const running = await slot.findByTitle(/Bake/);
    expect(running.querySelector(".lucide-activity")).toBeTruthy();
    expect(
      slot.getByTitle(/Failed ·/).querySelector('[aria-label="Failed"]'),
    ).toBeTruthy();
    for (const name of [/Confirm/, /Offline/, /Read logs/]) {
      expect(
        slot.getByTitle(name).querySelector(".lucide-activity"),
      ).toBeNull();
    }
  } finally {
    slot.lifecycle.unmount();
  }
});
it("jumps past the preceding status gap after a section collapses", async () => {
  const { slot, scroll } = await mount(true, [
    ...threads,
    ...Array.from({ length: 30 }, (_, i) =>
      thread("Job " + i, {
        status: "active",
        runtimeStatus: "active",
        indicator: "runtime",
      }),
    ),
  ]);
  try {
    Object.defineProperty(scroll, "scrollHeight", { value: 2200 });
    fireEvent.click(slot.getByText("Waiting"));
    fireEvent.click(slot.getByText("Jump"));
    fireEvent.click(slot.getByLabelText("Jump to Active"));
    // Header, collapsed Waiting, three Finished rows and the gap before Finished.
    expect(scroll.scrollTop).toBe(44 + 4 * 44 + 7);
  } finally {
    slot.lifecycle.unmount();
  }
});
it("shows a finished agent and independent task counts even on compact rows", async () => {
  const { slot } = await mount(true, [
    thread("Download", {
      indicator: "background-command",
      activity: { ...threads[0].activity, backgroundCommands: 2 },
    }),
    thread("Parallel", {
      status: "active",
      runtimeStatus: "active",
      indicator: "runtime",
      activity: { ...threads[0].activity, backgroundAgents: 1, workflows: 2 },
    }),
    thread("Plain"),
  ]);
  try {
    const row = await slot.findByTitle(/Download · Agent finished/);
    const badge = slot.getByRole("img", { name: "Background: 2 commands" });
    expect(badge.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
    expect(badge.textContent).toBe("2");
    expect(row.querySelector('[aria-label="Agent finished"]')).toBeTruthy();
    expect(
      slot.getByTitle(/Parallel/).querySelector(".lucide-activity"),
    ).toBeTruthy();
    expect(slot.getByTitle("Background: 2 commands").closest("a")).toBe(row);
    expect(
      slot.getByTitle("Background: 1 agent, 2 workflows").textContent,
    ).toBe("3");
    expect(
      slot.getByTitle(/Plain/).querySelector('[title^="Background:"]'),
    ).toBeNull();
    expect(slot.getByRole("button", { name: "Finished 2" })).toBeTruthy();
    expect(slot.getByRole("button", { name: "Active 1" })).toBeTruthy();
  } finally {
    slot.lifecycle.unmount();
  }
});

it("keeps the sheet usable when storage is blocked", async () => {
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("disabled");
    },
    setItem: () => {
      throw new Error("disabled");
    },
  });
  const { slot } = await mount(true);
  try {
    fireEvent.click(slot.getByText("Jump"));
    fireEvent.click(slot.getByText("Thread size"));
    fireEvent.click(slot.getByText("Comfortable"));
    expect(slot.getByText("Comfortable").getAttribute("aria-pressed")).toBe(
      "true",
    );
  } finally {
    slot.lifecycle.unmount();
  }
});

it("follows the visible viewport and removes listeners on close", async () => {
  const v = Object.assign(new EventTarget(), { height: 380, offsetTop: 41 });
  vi.stubGlobal("visualViewport", v);
  const remove = vi.spyOn(v, "removeEventListener");
  const { slot } = await mount(true);
  try {
    fireEvent.click(slot.getByText("Projects"));
    const dialog = slot.getByRole("dialog");
    expect(dialog.style.height).toBe("380px");
    expect(dialog.style.top).toBe("41px");
    v.height = 312;
    act(() => {
      v.dispatchEvent(new Event("resize"));
    });
    expect(dialog.style.height).toBe("312px");
    fireEvent.click(slot.getByLabelText("Close"));
    expect(remove).toHaveBeenCalledWith("resize", expect.any(Function));
    expect(remove).toHaveBeenCalledWith("scroll", expect.any(Function));
  } finally {
    slot.lifecycle.unmount();
  }
});

it("scopes archive search to the chosen project and cancels pending page requests", async () => {
  const fetchNextPage = vi.fn(async () => {});
  const { slot } = await mount(true, threads, {
    status: "ready",
    hasNextPage: true,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    fetchNextPage,
  });
  vi.useFakeTimers();
  try {
    fireEvent.click(slot.getByText("Projects"));
    fireEvent.click(slot.getByLabelText("Archive for HomeKit"));
    fireEvent.click(slot.getByLabelText("Search threads"));
    const input = slot.getByLabelText("Filter threads");
    fireEvent.change(input, { target: { value: "old" } });
    const links = slot.getByRole("dialog").querySelectorAll("a");
    expect(Array.from(links, (link) => link.getAttribute("href"))).toEqual([
      "/threads/Old",
    ]);
    fireEvent.click(slot.getByText(/Searching older threads/));
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchNextPage).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "missing" } });
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchNextPage).toHaveBeenCalledOnce();
    fireEvent.change(input, { target: { value: "another" } });
    fireEvent.click(slot.getByLabelText("Close"));
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchNextPage).toHaveBeenCalledOnce();
  } finally {
    slot.lifecycle.unmount();
    vi.useRealTimers();
  }
});

// jsdom doesn't calculate layout or apply pointer media queries. Use Chrome
// with the compiled plugin CSS and the same SDK-rendered markup as above.
if (process.env.INBOX_BROWSER_TESTS) {
  const projectName = "sample-audio-tools";
  async function layout(
    width: number,
    height: number,
    touch: boolean,
    name = projectName,
  ) {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({ channel: "chrome" });
    onTestFinished(() => browser.close());
    const { slot } = await mount(
      width < 740,
      threads,
      null,
      { Bake: { label: "⌘1", ariaKeyshortcuts: "Meta+1" } },
      projects.map((p) => (p.id === "Music" ? { ...p, name } : p)),
    );
    try {
      await slot.findByTitle(/Bake/);
      const page = await browser.newPage({
        viewport: { width, height },
        hasTouch: touch,
      });
      await page.setContent(`<style>@layer base {
        :root { --spacing: 4px }
        * { box-sizing: border-box; border: 0 solid; }
        body,button { margin:0; padding:0; font-family:system-ui,sans-serif; }
        main { width:260px; height:100vh; overflow:auto; }
      }</style><main data-bb-plugin="thread-inbox">${slot.container.innerHTML}</main>`);
      await page.addStyleTag({ path: "dist/app.css" });
      return page;
    } finally {
      slot.lifecycle.unmount();
    }
  }
  it("separates the final thread from the sticky toolbar at the scroll limit", async () => {
    const page = await layout(440, 380, true);
    const main = page.locator("main");
    const controls = page.locator("nav > div");
    const top = (await controls.boundingBox())!.y;
    await main.evaluate((el) => (el.scrollTop = el.scrollHeight));
    expect(await main.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    const last = (await page
      .locator('[data-sidebar-thread-id="Bake"]')
      .boundingBox())!;
    expect((await controls.boundingBox())!.y).toBe(top);
    expect(top - last.y - last.height).toBeGreaterThanOrEqual(8);
  });
  it("fits a long project name on large phones without crowding narrow drawers", async () => {
    const page = await layout(440, 956, true);
    const main = page.locator("main");
    const label = page
      .getByLabel("New thread in " + projectName)
      .getByText(projectName);
    for (const width of [299, 274, 214]) {
      await main.evaluate((el, w) => (el.style.width = w + "px"), width);
      expect(await main.evaluate((el) => el.scrollWidth)).toBe(width);
      for (const button of await page.locator("nav button").all()) {
        expect((await button.boundingBox())!.width).toBeGreaterThanOrEqual(44);
      }
      if (width >= 274) {
        expect(
          await label.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
      } else {
        expect(
          await label.evaluate((el) => getComputedStyle(el).textOverflow),
        ).toBe("ellipsis");
      }
    }
  });
  it("uses the extra width of a large desktop sidebar for the project name", async () => {
    const name = "sample-audio-production";
    const page = await layout(1280, 800, false, name);
    await page.locator("main").evaluate((el) => (el.style.width = "480px"));
    const label = page.getByLabel("New thread in " + name).getByText(name);
    expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
  });
  it("keeps shortcut labels visible and clear of the desktop menu on hover and focus", async () => {
    const page = await layout(1280, 800, false);
    const link = page.locator('[data-sidebar-thread-id="Bake"]');
    const hint = link.getByText("⌘1");
    const menu = page.getByLabel("Actions for Bake");
    async function checkShortcut() {
      expect(await hint.isVisible()).toBe(true);
      const box = (await hint.boundingBox())!;
      expect(await menu.evaluate((el) => getComputedStyle(el).opacity)).toBe(
        "1",
      );
      expect((await menu.boundingBox())!.x).toBeGreaterThanOrEqual(
        box.x + box.width,
      );
    }
    expect(await link.getAttribute("aria-keyshortcuts")).toBe("Meta+1");
    await link.hover();
    await checkShortcut();
    await page.mouse.move(500, 0);
    await link.focus();
    await checkShortcut();
    await menu.focus();
    await checkShortcut();
  });
  it.each([
    [956, 440],
    [768, 1024],
    [390, 844],
  ])(
    "keeps every toolbar target at least 44px on touch at %i × %i",
    async (width, height) => {
      const page = await layout(width, height, true);
      const buttons = page.locator("nav button");
      expect(await buttons.count()).toBe(4);
      for (const button of await buttons.all()) {
        const box = (await button.boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
      }
    },
  );
}
