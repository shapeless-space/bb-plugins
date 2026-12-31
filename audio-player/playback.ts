import { createControls } from "./controls";

// Keep one active native player per BB window. A virtualized row hands its
// element to the thread header before React removes the row.
export function createPlayback() {
  const docks = new Map<HTMLElement, string>();
  let active: ReturnType<typeof createTrack> | undefined;

  function createTrack(thread: string, message: string, file: string) {
    const url =
      "/api/v1/plugins/audio-player/http/stream?" +
      new URLSearchParams({ thread, file });
    const { box, audio, play, alert, retry, close } = createControls(
      file.split("/").pop() || file,
    );
    let request: AbortController | undefined;
    let floating = false;

    async function prepare() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      alert.hidden = true;
      play.disabled = true;
      audio.removeAttribute("src");
      audio.load();
      try {
        const res = await fetch(url + "&info=1", { signal: controller.signal });
        if (!res.ok) throw new Error();
        const { version } = await res.json();
        if (!controller.signal.aborted) {
          audio.src = url + "&version=" + encodeURIComponent(version);
          play.disabled = false;
        }
      } catch {
        if (!controller.signal.aborted) alert.hidden = false;
      }
    }

    function dispose() {
      if (active === track) active = undefined;
      request?.abort();
      audio.onplay = audio.onerror = audio.onended = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      box.remove();
    }

    function attach(slot: HTMLElement) {
      floating = false;
      close.hidden = true;
      delete box.dataset.position;
      slot.append(box);
      return () => {
        if (box.parentElement !== slot) return;
        if (active !== track || audio.ended) return dispose();
        floating = true;
        showControls();
      };
    }

    function showControls() {
      close.hidden = false;
      // Native browser panes can cover even high-z-index DOM overlays.
      // Prefer the original thread, then another visible chat after navigation.
      const visible = Array.from(docks).filter(
        ([slot]) =>
          slot.clientWidth > 0 &&
          getComputedStyle(slot).visibility === "visible",
      );
      const dock =
        visible.find(([, id]) => id === thread)?.[0] ?? visible[0]?.[0];
      box.dataset.position = dock ? "dock" : "overlay";
      const parent = dock ?? document.body;
      if (box.parentElement !== parent) parent.append(box);
    }

    const track = {
      thread,
      message,
      file,
      attach,
      showControls,
      dispose,
      audio,
      get floating() {
        return floating;
      },
    };
    audio.onplay = () => {
      if (active && active !== track) {
        if (active.floating) active.dispose();
        else active.audio.pause();
      }
      active = track;
    };
    audio.onended = () => {
      if (floating) dispose();
      else if (active === track) active = undefined;
    };
    audio.onerror = () => {
      alert.hidden = false;
    };
    close.onclick = dispose;
    retry.onclick = prepare;
    void prepare();
    return track;
  }

  return {
    registerDock(slot: HTMLElement, thread: string) {
      docks.set(slot, thread);
      // BB can keep inactive panes mounted while switching tabs.
      const observer = new ResizeObserver(() => {
        if (active?.floating) active.showControls();
      });
      observer.observe(slot);
      if (active?.floating) active.showControls();
      return () => {
        observer.disconnect();
        docks.delete(slot);
        if (active?.floating) active.showControls();
      };
    },
    mount(slot: HTMLElement, thread: string, message: string, file: string) {
      const existing =
        active?.floating &&
        active.thread === thread &&
        active.message === message &&
        active.file === file;
      return (existing ? active! : createTrack(thread, message, file)).attach(
        slot,
      );
    },
    hide(thread: string, message: string, files: string[]) {
      if (
        active?.thread === thread &&
        active.message === message &&
        files.includes(active.file)
      )
        active.dispose();
    },
    dispose() {
      active?.dispose();
    },
  };
}
