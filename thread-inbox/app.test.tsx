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
it("prioritises input and failures over running work; recognises background activity", () => {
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
  expect(
    sectionFor(
      thread("t", {
        activity: { ...threads[0].activity, backgroundAgents: 1 },
      }),
    ),
  ).toBe("Active");
  expect(sectionFor(thread("t", { queuedWork: "waiting" }))).toBe("Waiting");
  expect(sectionFor(threads[0])).toBe("Finished");
  expect(age(0, 3600000)).toBe("1h");
});
it("sorts by state and then pin and status time, excluding hidden and archived threads", () => {
  const rows = buildRows(
    [
      ...threads,
      thread("Pinned", { isPinned: true }),
      thread("Newer", { experimental_statusChangedAt: 80000 }),
    ],
    new Map(),
    { kind: "inbox" },
    "",
    new Set(),
  );
  expect(rows.map((r) => ("thread" in r ? r.thread.id : r.section))).toEqual([
    "Waiting",
    "Confirm",
    "Active",
    "Bake",
    "Finished",
    "Pinned",
    "Newer",
    "Read logs",
  ]);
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
async function mount(isCompactViewport = false) {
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
      sidebarThreads: { projects, threads },
    },
  );
  return { slot, onNavigate, app };
}
it("shows threads without project headers, collapses groups and searches by project", async () => {
  const { slot } = await mount();
  try {
    expect(slot.queryByText("HomeKit")).toBeNull();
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

it("offers visible rows to Project Badges, including late loads, and releases old targets", async () => {
  const { slot } = await mount();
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
    const host = link.querySelector<HTMLSpanElement>("span.empty\\:hidden")!;
    expect(host.childNodes.length).toBe(0);
    document.dispatchEvent(new Event("project-badges:ready"));
    expect(targets.size).toBe(3);
    expect(targets.get(host)).toBe("Music");
    expect(host.textContent).toBe("Mu");
    expect(host.nextElementSibling?.classList.contains("truncate")).toBe(true);
    fireEvent.click(slot.getByText("Active"));
    expect(targets.has(host)).toBe(false);
    fireEvent.click(slot.getByText("Projects"));
    fireEvent.click(slot.getByLabelText("Archive for HomeKit"));
    await slot.findByTitle(/HomeKit · Old/);
    expect([...targets.values()]).toEqual(["HomeKit"]);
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
