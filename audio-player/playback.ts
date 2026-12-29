// Keep one active native player per BB window. A virtualized row hands its
// element to the floating controls before React removes the row.
export function createPlayback() {
  let active: ReturnType<typeof createTrack> | undefined;

  function createTrack(thread: string, message: string, file: string) {
    const url =
      "/api/v1/plugins/audio-player/http/stream?" +
      new URLSearchParams({ thread, file });
    const box = document.createElement("div");
    const title = document.createElement("div");
    title.textContent = file.split("/").pop() || file;
    title.style.cssText =
      "font-size:13px;overflow-wrap:anywhere;margin-bottom:4px";
    const audio = new Audio();
    audio.controls = true;
    audio.preload = "none";
    audio.setAttribute("aria-label", title.textContent);
    audio.style.cssText = "display:block;width:100%";
    const alert = document.createElement("div");
    alert.setAttribute("role", "alert");
    alert.textContent = "Audio changed or unavailable. ";
    const retry = document.createElement("button");
    retry.textContent = "Reload audio";
    alert.append(retry);
    alert.hidden = true;
    const close = document.createElement("button");
    close.textContent = "Close player";
    box.append(title, audio, alert, close);
    let request: AbortController | undefined;
    let floating = false;

    async function prepare() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      alert.hidden = true;
      audio.removeAttribute("src");
      audio.load();
      try {
        const res = await fetch(url + "&info=1", { signal: controller.signal });
        if (!res.ok) throw new Error();
        const { version } = await res.json();
        if (!controller.signal.aborted)
          audio.src = url + "&version=" + encodeURIComponent(version);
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
      box.style.cssText = "";
      slot.append(box);
      return () => {
        if (box.parentElement !== slot) return;
        if (active !== track || audio.ended) return dispose();
        floating = true;
        close.hidden = false;
        box.style.cssText =
          "position:fixed;top:calc(env(safe-area-inset-top, 0px) + 8px);right:8px;width:min(360px,calc(100vw - 16px));box-sizing:border-box;padding:10px;border-radius:12px;background:Canvas;color:CanvasText;box-shadow:0 2px 16px #0004;z-index:1000";
        document.body.append(box);
      };
    }

    const track = {
      thread,
      message,
      file,
      attach,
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
