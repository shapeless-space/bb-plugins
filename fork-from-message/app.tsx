import { useEffect, useSyncExternalStore } from "react";
import {
  definePluginApp,
  experimental_MESSAGE_ACTION_GROUPS as GROUPS,
  experimental_showErrorToast as showErrorToast,
  experimental_useProviders as useProviders,
  experimental_useThread as useThread,
  useComposer,
} from "@get-bb/plugin-sdk/app";
import { appendDraft, forkFromMessage, type Draft } from "./fork";

const NEW_THREAD = "new-thread";

// Drafts on their way to a composer that is not on screen yet, by thread id.
const pending = new Map<string, Draft>();
const listeners = new Set<() => void>();

function deliver(key: string, draft: Draft) {
  pending.set(key, draft);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Renders nothing; moves a pending draft into the composer it is mounted on. */
function DraftReceiver() {
  const composer = useComposer();
  const { scope } = composer;
  const key =
    scope.kind === "thread"
      ? scope.threadId
      : scope.kind === "new-thread"
        ? NEW_THREAD
        : null;
  const draft = useSyncExternalStore(subscribe, () =>
    key === null ? undefined : pending.get(key),
  );
  useEffect(() => {
    if (key === null || draft === undefined || pending.get(key) !== draft) {
      return;
    }
    // `replace` throws and changes nothing when BB rejects the draft. Keep the
    // draft pending until its text is in the composer.
    try {
      try {
        composer.replace((current) => appendDraft(current, draft));
      } catch (error) {
        const text = { text: draft.text, mentions: [], attachments: [] };
        composer.replace((current) => appendDraft(current, text));
        showErrorToast({
          error,
          fallbackMessage: "Restored only the text of your message",
        });
      }
      pending.delete(key);
      composer.focus();
    } catch (error) {
      showErrorToast({
        error,
        fallbackMessage: "Could not put your message in the composer",
      });
    }
  }, [composer, draft, key]);
  return null;
}

/** Where the thread's provider can fork: any turn, only the last, or never. */
function useForkSupport({ threadId }: { threadId: string }) {
  const { thread } = useThread(threadId);
  const { providers } = useProviders();
  if (!thread || thread.environmentId === null || thread.archivedAt !== null) {
    return "none";
  }
  const capabilities = providers.find(
    ({ id }) => id === thread.providerId,
  )?.capabilities;
  if (!capabilities?.supportsFork) return "none";
  return capabilities.supportsSessionRewind ? "any-turn" : "last-turn";
}

export default definePluginApp((app) => {
  const running = new Set<string>();

  app.composer.customize({
    id: "draft-receiver",
    scopes: ["thread", "new-thread"],
    banners: [{ id: "receiver", chrome: "bare", component: DraftReceiver }],
  });

  app.slots.messageAction({
    id: "fork",
    title: "Fork from this message",
    icon: "Fork",
    experimental_group: GROUPS.branch,
    experimental_order: 20,
    experimental_useData: useForkSupport,
    experimental_item({ message, composer, data, sdk, navigate }) {
      if (data === "none" || !composer || !message.experimental_settled) {
        return null;
      }
      if (message.role === "user") {
        // Forking before a message means forking at an earlier turn.
        if (data !== "any-turn") return null;
        // A message sent into a running turn is accepted at a later sequence
        // than it was requested at. BB cannot fork inside a turn.
        if (message.sourceSeqEnd !== message.experimental_messageSeq) {
          return null;
        }
      }
      return {
        label: "Fork from this message",
        async run() {
          if (running.has(message.id)) return;
          running.add(message.id);
          try {
            const result = await forkFromMessage(
              sdk,
              message,
              // While a queued message is edited, `composer` is its editor.
              composer.scope.kind === "thread" ? composer.selection : null,
            );
            if (result.kind === "empty") {
              deliver(NEW_THREAD, result.draft);
              navigate.toCompose({
                projectId: result.projectId,
                focusPrompt: true,
              });
              return;
            }
            if (result.draft) deliver(result.threadId, result.draft);
            navigate.toThread(result.threadId);
            if (result.settingsError !== undefined) {
              showErrorToast({
                error: result.settingsError,
                fallbackMessage: "Forked, but check the settings of the new thread",
              });
            }
          } catch (error) {
            showErrorToast({
              error,
              fallbackMessage: "Could not fork from this message",
            });
          } finally {
            running.delete(message.id);
          }
        },
      };
    },
  });
});
