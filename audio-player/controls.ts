const icons = {
  play: '<path fill="currentColor" stroke="none" d="M6 4.6Q6 2.5 8 3.6L21 11Q22.6 12 21 13L8 20.4Q6 21.5 6 19.4Z"/>',
  pause: '<path stroke-width="4" d="M8 5v14M16 5v14"/>',
  sound: '<path d="M3 9h4l5-4v14l-5-4H3zM16 9q3 3 0 6M19 6q6 6 0 12"/>',
  muted: '<path d="M3 9h4l5-4v14l-5-4H3zM16 10l5 5m0-5-5 5"/>',
  more: '<path stroke-width="3.4" d="M5 12h.01M12 12h.01M19 12h.01"/>',
  close: '<path d="M6 6l12 12M6 18 18 6"/>',
};

function icon(
  button: HTMLButtonElement,
  name: keyof typeof icons,
  label: string,
) {
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.innerHTML = `<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
}

function time(seconds: number) {
  if (!Number.isFinite(seconds)) return "–:––";
  return (
    Math.floor(seconds / 60) +
    ":" +
    String(Math.floor(seconds % 60)).padStart(2, "0")
  );
}

export function createControls(filename: string) {
  const box = document.createElement("div");
  box.className = "bb-audio";
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", filename);
  box.innerHTML = `
    <div class="ba-row">
      <button class="ba-play"></button>
      <div class="ba-info">
        <div class="ba-name"></div>
        <div class="ba-meta"><span></span><span></span></div>
      </div>
      <button class="ba-sound"></button>
      <button class="ba-more"></button>
      <button class="ba-close" hidden></button>
    </div>
    <input type="range" min="0" step="0.1" value="0" aria-label="Seek" disabled>
    <audio preload="none" hidden></audio>
    <div role="alert" hidden>Audio changed or unavailable. <button type="button">Reload audio</button></div>`;
  const audio = box.querySelector("audio")!;
  audio.setAttribute("aria-label", filename);
  const [play, sound, more, close, retry] = box.querySelectorAll("button");
  const alert = box.querySelector<HTMLElement>("[role=alert]")!;
  const seek = box.querySelector("input")!;
  const title = box.querySelector<HTMLElement>(".ba-name")!;
  const [format, clock] = box.querySelectorAll("span");
  title.title = filename;
  const stem = filename.replace(/\.[^.]+$/, "");
  const name =
    stem.replace(/^\d{4}-\d\d-\d\d \d\d-\d\d-\d\d - /, "") || filename;
  title.textContent = name;
  format.textContent = filename.slice(stem.length + 1).toUpperCase();

  function syncTime() {
    const duration = audio.duration;
    seek.disabled = !(duration > 0 && Number.isFinite(duration));
    seek.max = seek.disabled ? "1" : String(duration);
    seek.value = String(audio.currentTime);
    seek.style.setProperty(
      "--played",
      seek.disabled ? "0%" : (audio.currentTime / duration) * 100 + "%",
    );
    clock.textContent = time(audio.currentTime) + " / " + time(duration);
    seek.setAttribute("aria-valuetext", clock.textContent);
  }
  function syncPlay() {
    if (audio.paused) icon(play, "play", "Play");
    else icon(play, "pause", "Pause");
  }
  function syncSound() {
    if (audio.muted || audio.volume === 0) icon(sound, "muted", "Unmute");
    else icon(sound, "sound", "Mute");
  }
  icon(close, "close", "Close player");
  icon(more, "more", "Show native controls");
  more.onclick = () => {
    audio.controls = !audio.controls;
    title.textContent = audio.controls ? filename : name;
    audio.hidden = !audio.controls;
    seek.hidden = audio.controls;
    box.classList.toggle("ba-expanded", audio.controls);
    more.setAttribute("aria-expanded", String(audio.controls));
    icon(
      more,
      "more",
      audio.controls ? "Hide native controls" : "Show native controls",
    );
  };
  sound.onclick = () => {
    if (!audio.volume) {
      audio.volume = 1;
      audio.muted = false;
    } else audio.muted = !audio.muted;
  };
  seek.oninput = () => {
    audio.currentTime = seek.valueAsNumber;
    syncTime();
  };
  play.onclick = () => {
    if (!audio.paused) return audio.pause();
    audio.play().catch((error) => {
      if (error.name !== "AbortError") alert.hidden = false;
    });
  };
  audio.addEventListener("play", syncPlay);
  audio.onpause = syncPlay;
  audio.onvolumechange = syncSound;
  audio.ontimeupdate = audio.ondurationchange = audio.onemptied = syncTime;
  syncTime();
  syncPlay();
  syncSound();
  return { box, audio, play, alert, retry, close };
}
