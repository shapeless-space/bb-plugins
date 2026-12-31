// @vitest-environment jsdom
import { fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { it, expect, vi } from "vitest";
const project = {
  id: "proj_1",
  name: "HomeKit",
  href: "/compose",
  settingsHref: "/settings",
  isPersonal: false,
};
it("loads saved settings, selects an icon and separate thread colour, and resets", async () => {
  const app = await loadPluginApp(() => import("./app"));
  expect(app.threadLists[0].id).toBe("projects");
  const save = vi.fn(() => null);
  const slot = renderSlot(
    app.navPanels[0],
    { subPath: "" },
    {
      sidebarThreads: { projects: [project] },
      rpc: {
        list: () => [
          {
            id: project.id,
            style: { icon: "Star", color: "#abcd01", threads: null },
          },
        ],
        save,
      },
    },
  );
  try {
    expect(
      (await slot.findByRole("button", { name: "Star" })).getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    fireEvent.change(slot.getByRole("searchbox"), {
      target: { value: "rock" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Rocket" }));
    fireEvent.click(slot.getByRole("checkbox"));
    fireEvent.change(slot.getByLabelText("Custom Thread colour"), {
      target: { value: "#abcdef" },
    });
    fireEvent.click(slot.getByText("Save changes"));
    await slot.findByText("Saved");
    expect(save.mock.calls[0][0]).toEqual({
      id: project.id,
      style: { icon: "Rocket", color: "#abcd01", threads: "#abcdef" },
    });
    fireEvent.click(slot.getByText("Reset to automatic"));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1][0]).toEqual({ id: project.id, style: null });
  } finally {
    slot.lifecycle.unmount();
  }
});
it("groups visible threads, applies the override and collapses the project", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const scroll = document.createElement("div");
  Object.defineProperty(scroll, "clientHeight", { value: 600 });
  Object.defineProperty(scroll, "clientWidth", { value: 280 });
  const thread = {
    id: "thr_1",
    projectId: project.id,
    displayTitle: "First",
    title: "First",
    href: "/first",
    indicator: "none",
    status: "idle",
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0 },
  };
  const slot = renderSlot(
    app.threadLists[0],
    {
      activeProjectId: null,
      activeThreadId: null,
      onNavigate: vi.fn(),
      isCompactViewport: false,
      experimental_scrollElement: scroll,
    },
    {
      sidebarThreads: {
        projects: [project],
        threads: [
          thread,
          { ...thread, id: "thr_2", isHidden: true },
          { ...thread, id: "thr_3", isArchived: true },
        ],
      },
      rpc: {
        list: () => [
          {
            id: project.id,
            style: { icon: null, color: "#abcd01", threads: "#123456" },
          },
        ],
      },
    },
  );
  try {
    const header = await slot.findByTitle("HomeKit");
    expect(header.textContent).toContain("HK");
    const row = slot.getByTitle("First");
    await waitFor(() =>
      expect(row.closest<HTMLElement>(".group")?.style.borderLeft).toContain(
        "rgb(18, 52, 86)",
      ),
    );
    fireEvent.click(header);
    expect(slot.queryByTitle("First")).toBeNull();
  } finally {
    slot.lifecycle.unmount();
  }
});

it("shares one live style read across inbox badges and releases recycled rows", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const element = document.createElement("span");
  const second = document.createElement("span");
  const detail = { element, projectId: project.id, projectName: project.name };
  const send = (kind: string, target = detail) =>
    fireEvent(
      document,
      new CustomEvent("project-badges:" + kind, { detail: target }),
    );
  const ready = () => {
    for (const target of [element, second])
      document.dispatchEvent(
        new CustomEvent("project-badges:mount", {
          detail: { ...detail, element: target },
        }),
      );
  };
  document.addEventListener("project-badges:ready", ready);
  let saved = true;
  const list = vi.fn(() =>
    saved
      ? [
          {
            id: project.id,
            style: { icon: "House", color: "#abcdef", threads: "#123456" },
          },
        ]
      : [],
  );
  const slot = renderSlot(app.appOverlays[0], {}, { rpc: { list } });
  try {
    await waitFor(() => expect(element.querySelector("svg")).toBeTruthy());
    expect(second.querySelector("svg")).toBeTruthy();
    expect(
      element.querySelector<HTMLElement>("[aria-hidden]")?.style.background,
    ).toBe("rgb(171, 205, 239)");
    expect(element.querySelector("span")?.style.boxShadow).toContain("#123456");
    expect(list).toHaveBeenCalledTimes(1);
    send("unmount");
    expect(element.childElementCount).toBe(0);
    saved = false;
    await slot.behavior.emitRealtime("styles-changed", { id: project.id });
    await waitFor(() => expect(second.textContent).toBe("HK"));
    await slot.behavior.setRealtimeConnectionState("reconnecting");
    saved = true;
    await slot.behavior.setRealtimeConnectionState("connected");
    await waitFor(() => expect(second.querySelector("svg")).toBeTruthy());
    expect(list).toHaveBeenCalledTimes(3);
    send("mount", {
      ...detail,
      element: second,
      projectName: "Music Studio",
      projectId: "other",
    });
    send("unmount", { ...detail, element: second });
    expect(second.textContent).toBe("MS");
  } finally {
    document.removeEventListener("project-badges:ready", ready);
    slot.lifecycle.unmount();
  }
  expect(second.childElementCount).toBe(0);
});
