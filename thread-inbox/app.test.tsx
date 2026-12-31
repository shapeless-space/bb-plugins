// @vitest-environment jsdom
import { fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { it, expect, vi, afterEach, beforeAll } from "vitest";
import { sectionFor, buildRows, age } from "./model";
import type { PluginSidebarThread as Thread } from "@get-bb/plugin-sdk/app";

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
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => vi.restoreAllMocks());
async function mount(isCompactViewport = false, items = threads) {
  const app = await loadPluginApp(() => import("./app"));
  const scroll = document.createElement("div");
  Object.defineProperties(scroll, {
    clientHeight: { value: 600 },
    clientWidth: { value: 280 },
  });
  const onNavigate = vi.fn();
  const slot = renderSlot(
    app.threadLists[0],
    {
      activeProjectId: "Music",
      activeThreadId: null,
      onNavigate,
      isCompactViewport,
      experimental_scrollElement: scroll,
    },
    {
      sidebarThreads: { projects, threads: items },
    },
  );
  return { slot, onNavigate, app };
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
    expect(slot.queryByTitle(/Read logs/)).toBeNull();
    expect(slot.queryByText("HomeKit")).toBeNull();
    expect(slot.getByText("Music")).toBeTruthy();
    expect(slot.getByTitle(/Bake/).getAttribute("href")).toBe("/threads/Bake");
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
  "uses a single BB footer action outside the list (compact %s)",
  async (compact) => {
    const { slot, onNavigate, app } = await mount(compact);
    const toCompose = vi.fn();
    const [action] = app.experimentalSidebarFooterItems;
    expect(app.experimentalSidebarFooterItems).toHaveLength(1);
    expect(action).toMatchObject({
      kind: "action",
      label: "New thread",
      icon: "MessageCirclePlus",
    });
    if (action.kind !== "action") throw new Error("Expected action");
    const activate = () =>
      action.onActivate({ navigate: { toCompose } } as Parameters<
        typeof action.onActivate
      >[0]);
    try {
      expect(slot.queryByRole("button", { name: "New thread" })).toBeNull();
      fireEvent.click(slot.getByLabelText("Search threads"));
      fireEvent.change(slot.getByLabelText("Filter threads"), {
        target: { value: "no matches" },
      });
      activate();
      expect(toCompose).toHaveBeenCalledWith({
        projectId: "Music",
        focusPrompt: true,
      });
      expect(onNavigate).toHaveBeenCalledTimes(compact ? 1 : 0);
    } finally {
      slot.lifecycle.unmount();
    }
    activate();
    expect(toCompose).toHaveBeenLastCalledWith({ focusPrompt: true });
    expect(onNavigate).toHaveBeenCalledTimes(compact ? 1 : 0);
  },
);

it("changes the footer target with the archive and restores it on return", async () => {
  const { slot, onNavigate, app } = await mount(true);
  const toCompose = vi.fn();
  const [action] = app.experimentalSidebarFooterItems;
  if (action.kind !== "action") throw new Error("Expected action");
  const activate = () =>
    action.onActivate({ navigate: { toCompose } } as Parameters<
      typeof action.onActivate
    >[0]);
  try {
    fireEvent.click(slot.getByText("Projects"));
    fireEvent.click(slot.getByLabelText("Archive for HomeKit"));
    activate();
    expect(toCompose).toHaveBeenLastCalledWith({
      projectId: "HomeKit",
      focusPrompt: true,
    });
    fireEvent.click(slot.getByLabelText("Back to inbox"));
    activate();
    expect(toCompose).toHaveBeenLastCalledWith({
      projectId: "Music",
      focusPrompt: true,
    });
    expect(onNavigate).toHaveBeenCalledTimes(2);
  } finally {
    slot.lifecycle.unmount();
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
