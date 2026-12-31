import "./player.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { linkedAudio } from "./links";
import { audioType } from "./audio";
import { createPlayback } from "./playback";

export default definePluginApp((app) => {
  const playback = createPlayback();
  app.contentScripts.register({
    id: "audio-lifecycle",
    mount: () => playback.dispose,
  });

  app.slots.experimental_threadHeaderRow({
    id: "audio-dock",
    component: function AudioDock({ threadId }) {
      const slot = useRef<HTMLDivElement>(null);
      useLayoutEffect(
        () => playback.registerDock(slot.current!, threadId),
        [threadId],
      );
      return <div ref={slot} style={{ minWidth: 0, width: "100%" }} />;
    },
  });

  function Player({
    thread,
    message,
    file,
  }: {
    thread: string;
    message: string;
    file: string;
  }) {
    const slot = useRef<HTMLDivElement>(null);
    useLayoutEffect(
      () => playback.mount(slot.current!, thread, message, file),
      [thread, message, file],
    );
    return (
      <div
        ref={slot}
        style={{ width: "min(100%, 400px)", minWidth: 0, paddingBlock: 6 }}
      />
    );
  }

  app.slots.messageDirective({
    id: "audio",
    component: ({ attributes, message, source }) =>
      audioType(attributes.file) ? (
        <Player
          key={attributes.file}
          file={attributes.file}
          message={message.id}
          thread={message.threadId}
        />
      ) : (
        <code>{source}</code>
      ),
  });

  // Keep legacy links opt-in without fetching the text of every visible message.
  const actions = new EventTarget();
  // Restore expanded link players when BB recycles a message.
  const expanded = new Map<string, string[]>();
  app.slots.experimental_messageMetadata({
    id: "linked-audio",
    component: function LinkedPlayers({ message }) {
      const id = JSON.stringify([message.threadId, message.id]);
      const [files, setFiles] = useState<string[]>(
        () => expanded.get(id) ?? [],
      );
      useEffect(() => {
        const show = (event: Event) =>
          setFiles((event as CustomEvent<string[]>).detail);
        actions.addEventListener(id, show);
        return () => actions.removeEventListener(id, show);
      }, [id]);
      if (!files.length) return null;
      return (
        <div style={{ width: "100%", minWidth: 0 }}>
          {files.map((file) => (
            <Player
              key={file}
              file={file}
              message={message.id}
              thread={message.threadId}
            />
          ))}
          <button
            onClick={() => {
              playback.hide(message.threadId, message.id, files);
              expanded.delete(id);
              setFiles([]);
            }}
          >
            Hide player
          </button>
        </div>
      );
    },
  });
  app.slots.messageAction({
    id: "play-links",
    title: "Show audio player",
    icon: "AudioLines",
    experimental_item({ message }) {
      if (message.role !== "assistant" || !message.experimental_settled)
        return null;
      const files = linkedAudio(message.text);
      if (!files.length) return null;
      return {
        label: "Show audio player",
        run() {
          const id = JSON.stringify([message.threadId, message.id]);
          expanded.set(id, files);
          if (expanded.size > 50)
            expanded.delete(expanded.keys().next().value!);
          actions.dispatchEvent(new CustomEvent(id, { detail: files }));
        },
      };
    },
  });
});
