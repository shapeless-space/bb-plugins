import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { toast } from "sonner";
import {
  definePluginApp,
  experimental_ProviderModelPicker as ProviderModelPicker,
  experimental_showErrorToast,
  experimental_useCommandShortcut,
  experimental_usePluginId,
  experimental_useProviders,
  useComposer,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  type ExperimentalProviderModelPickerValue,
  type PluginCommandShortcut,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import type {
  CuratedModelOption,
  PluginConfigState,
  ThreadSuggestions,
  rpcContract,
} from "./server";
import { threadSuggestionsSchema } from "./next-message-schemas.js";
import { MemorySettingsSection } from "./memory-settings.js";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";

const SUGGESTIONS_CHANGED_CHANNEL = "suggestions-changed";

/** Actions of a mounted banner that is showing a suggestion, for bb commands. */
interface VisibleSuggestion {
  threadId: string;
  count: number;
  accept(invert: boolean): Promise<void>;
  cycle(delta: number): void;
  dismiss(): Promise<void>;
  hasFocus(): boolean;
}

const visibleSuggestions = new Set<VisibleSuggestion>();

/** The thread's visible suggestion; the focused pane wins when several show it. */
function findVisibleSuggestion(
  composer: PluginComposerApi,
): VisibleSuggestion | null {
  const { scope } = composer;
  if (scope.kind !== "thread" || composer.isRunning || !composer.isEmpty) {
    return null;
  }
  const matches = [...visibleSuggestions].filter(
    (item) => item.threadId === scope.threadId,
  );
  return matches.find((item) => item.hasFocus()) ?? matches.at(-1) ?? null;
}

interface SuggestionSignalPayload {
  threadId?: string;
}

/** Locate the composer's editable input element strictly for the built-in keys (Tab / Esc). */
function findComposerInputElement(anchor: HTMLElement | null): HTMLElement | null {
  if (!anchor) return null;
  let current: HTMLElement | null = anchor.parentElement;
  let depth = 0;
  while (current && depth < 8) {
    const candidate = current.querySelector<HTMLElement>(
      'textarea:not([disabled]), [contenteditable="true"]',
    );
    if (candidate) return candidate;
    current = current.parentElement;
    depth += 1;
  }
  return null;
}

export async function applySuggestionToComposer(args: {
  composer: PluginComposerApi;
  suggestion: string;
  shouldSend: boolean;
  onAccepted?: () => void;
}): Promise<boolean> {
  const text = args.suggestion.trim();
  if (!text) return false;

  args.composer.replace({ text, mentions: [] });

  if (!args.shouldSend) {
    args.composer.focus();
    args.onAccepted?.();
    return true;
  }

  try {
    await args.composer.submit();
    args.onAccepted?.();
    return true;
  } catch {
    args.composer.focus();
    return false;
  }
}

function CuratedModelCard({
  option,
  selected,
  disabled,
  onSelect,
}: {
  option: CuratedModelOption;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled || !option.providerAvailable}
      onClick={onSelect}
      className={`group flex w-full items-start justify-between gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        selected
          ? "border-foreground/40 bg-accent/70 text-foreground"
          : "border-border bg-card text-foreground hover:border-foreground/25 hover:bg-accent/40"
      }`}
    >
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-sm font-medium">{option.displayName}</span>
          {option.recommended ? (
            <span className="rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              Recommended
            </span>
          ) : null}
          {option.serviceTier === "fast" ? (
            <span className="rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
              Fast
            </span>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">{option.description}</p>
      </div>

      <span
        aria-hidden="true"
        className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border ${
          selected
            ? "border-foreground bg-foreground text-background"
            : "border-border bg-transparent"
        }`}
      >
        {selected ? <Icon name="Check" className="size-2.5" /> : null}
      </span>
    </button>
  );
}

export function NextMessageSettingsSection() {
  const rpc = useRpc<typeof rpcContract>();
  const pluginId = experimental_usePluginId();
  const { providers, status: providersStatus } = experimental_useProviders();

  const [config, setConfig] = useState<PluginConfigState | null>(null);
  const [saving, setSaving] = useState(false);
  const [showOtherPicker, setShowOtherPicker] = useState(false);

  const loadConfig = useCallback(async () => {
    try {
      const next = await rpc.call("getConfig", null);
      setConfig(next);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Could not load Next Message settings",
      });
    }
  }, [rpc]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const codexOptions = useMemo(
    () =>
      (config?.curatedModels ?? []).filter((m) => m.providerId === "codex"),
    [config?.curatedModels],
  );
  const claudeOptions = useMemo(
    () =>
      (config?.curatedModels ?? []).filter(
        (m) => m.providerId === "claude-code",
      ),
    [config?.curatedModels],
  );

  const isMatchThread = config?.providerId === "match-thread";

  const isCustomModel = useMemo(() => {
    if (!config || isMatchThread || !config.providerId) return false;
    return !config.curatedModels.some(
      (opt) =>
        opt.providerId === config.providerId && opt.model === config.model,
    );
  }, [config, isMatchThread]);

  const defaultProviderId = useMemo(() => {
    const availableProvider = providers.find((p) => p.available);
    return availableProvider?.id ?? providers[0]?.id ?? "";
  }, [providers]);

  const pickerValue: ExperimentalProviderModelPickerValue | null = useMemo(() => {
    const providerId =
      (!isMatchThread && config?.providerId) || defaultProviderId;
    if (!providerId) return null;
    return {
      providerId,
      model: (!isMatchThread && config?.model) || "",
      reasoningLevel: ((config?.reasoningLevel ||
        "low") as ExperimentalProviderModelPickerValue["reasoningLevel"]),
      ...(config?.serviceTier
        ? {
            serviceTier:
              config.serviceTier as ExperimentalProviderModelPickerValue["serviceTier"],
          }
        : {}),
    };
  }, [
    config?.model,
    config?.providerId,
    config?.reasoningLevel,
    config?.serviceTier,
    defaultProviderId,
    isMatchThread,
  ]);

  const saveSelection = useCallback(
    async (
      next: {
        providerId: string;
        model: string;
        reasoningLevel?: string;
        serviceTier?: string;
      },
      successLabel: string,
    ) => {
      setSaving(true);
      try {
        const updated = await rpc.call("setModelSelection", next);
        setConfig(updated);
        toast.success(successLabel);
      } catch (error) {
        experimental_showErrorToast({
          error,
          fallbackMessage: "Could not save provider & model selection",
        });
      } finally {
        setSaving(false);
      }
    },
    [rpc],
  );

  const codexAvailable = codexOptions.some((o) => o.providerAvailable);
  const claudeAvailable = claudeOptions.some((o) => o.providerAvailable);

  return (
    <div
      data-bb-plugin={pluginId}
      data-bb-plugin-root
      className="space-y-4 text-sm"
    >
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-2 rounded-lg border border-border bg-card/50 p-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Codex · Luna
            </span>
            <span className="text-[11px] text-muted-foreground">
              {codexAvailable ? "Ready" : "Not signed in"}
            </span>
          </div>
          <div className="space-y-2">
            {codexOptions.map((option) => (
              <CuratedModelCard
                key={`${option.providerId}:${option.model}`}
                option={option}
                selected={
                  !isMatchThread &&
                  config?.providerId === option.providerId &&
                  config?.model === option.model
                }
                disabled={saving}
                onSelect={() =>
                  void saveSelection(
                    {
                      providerId: option.providerId,
                      model: option.model,
                      reasoningLevel: option.reasoningLevel,
                      ...(option.serviceTier
                        ? { serviceTier: option.serviceTier }
                        : {}),
                    },
                    `Using Codex · ${option.displayName}`,
                  )
                }
              />
            ))}
          </div>
        </div>

        <div className="space-y-2 rounded-lg border border-border bg-card/50 p-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Claude Code · Haiku
            </span>
            <span className="text-[11px] text-muted-foreground">
              {claudeAvailable ? "Ready" : "Not signed in"}
            </span>
          </div>
          <div className="space-y-2">
            {claudeOptions.map((option) => (
              <CuratedModelCard
                key={`${option.providerId}:${option.model}`}
                option={option}
                selected={
                  !isMatchThread &&
                  config?.providerId === option.providerId &&
                  config?.model === option.model
                }
                disabled={saving}
                onSelect={() =>
                  void saveSelection(
                    {
                      providerId: option.providerId,
                      model: option.model,
                      reasoningLevel: option.reasoningLevel,
                      ...(option.serviceTier
                        ? { serviceTier: option.serviceTier }
                        : {}),
                    },
                    `Using Claude Code · ${option.displayName}`,
                  )
                }
              />
            ))}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={isMatchThread ? "secondary" : "outline"}
            size="sm"
            disabled={saving}
            onClick={() =>
              void saveSelection(
                {
                  providerId: "match-thread",
                  model: "",
                  reasoningLevel: "",
                  serviceTier: "",
                },
                "Suggestions will match the current thread's provider",
              )
            }
          >
            {isMatchThread ? (
              <Icon name="Check" className="mr-1.5 size-3.5" />
            ) : null}
            Match current thread
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setShowOtherPicker((prev) => !prev)}
          >
            {showOtherPicker || isCustomModel
              ? "Hide custom picker"
              : "Other provider or model…"}
          </Button>
        </div>

        {showOtherPicker || isCustomModel ? (
          <div className="flex items-center gap-2">
            {pickerValue ? (
              <ProviderModelPicker
                value={pickerValue}
                onChange={(next) =>
                  void saveSelection(
                    {
                      providerId: next.providerId,
                      model: next.model,
                      reasoningLevel: next.reasoningLevel,
                      ...(next.serviceTier
                        ? { serviceTier: next.serviceTier }
                        : {}),
                    },
                    `Using ${next.providerId} · ${next.model}`,
                  )
                }
                allowProviderChange
                align="end"
                disabled={saving || providersStatus === "loading"}
                mixed={isMatchThread}
              />
            ) : null}
          </div>
        ) : null}
      </div>

      <p className="text-xs text-muted-foreground">
        While a suggestion shows and the chatbox is empty, Tab accepts it,
        Shift+Tab does the opposite (fill instead of send, or send instead of
        fill), and Esc dismisses it. Change the other shortcuts in Settings →
        Keyboard.
      </p>
    </div>
  );
}

/**
 * Zero-layout-shift floating suggestion pill anchored directly above the composer.
 *
 * Key UX guarantees:
 * - Always occupies `h-0` in document flow so appearing, disappearing, typing,
 *   backspacing, or dismissing NEVER shifts the chatbox or timeline vertically.
 * - 24px tall so it fits the empty strip between the last message's action
 *   buttons and the composer, never covering those buttons.
 * - Sized to fit its text (`inline-flex max-w-full`) rather than spanning full
 *   width on desktop, leaving the transcript unobstructed.
 * - Never overlays or intercepts clicks inside the composer input box.
 * - Fades out in place when typing (`!composer.isEmpty`) and fades back in if
 *   cleared, with Tab / Shift+Tab / Esc when empty; other shortcuts are bb commands.
 */
export function NextMessageBanner() {
  const composer = useComposer();
  const rpc = useRpc<typeof rpcContract>();
  const connectionState = useRealtimeConnectionState();
  const pluginId = experimental_usePluginId();

  const threadId =
    composer.scope.kind === "thread" ? composer.scope.threadId : null;
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const requestSeqRef = useRef(0);
  const activeThreadIdRef = useRef<string | null>(threadId);
  activeThreadIdRef.current = threadId;

  const [state, setState] = useState<ThreadSuggestions | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const previousConnectionRef = useRef(connectionState);

  const loadSuggestions = useCallback(
    async (targetThreadId: string | null) => {
      if (!targetThreadId) return;
      const seq = ++requestSeqRef.current;
      try {
        const next = await rpc.call("getSuggestions", {
          threadId: targetThreadId,
        });
        if (
          seq !== requestSeqRef.current ||
          activeThreadIdRef.current !== targetThreadId
        ) {
          return;
        }
        setState(next);
        setActiveIndex(0);
      } catch {
        // Quietly ignore transient read errors so the composer stays clean.
      }
    },
    [rpc],
  );

  useEffect(() => {
    requestSeqRef.current += 1;
    setState(null);
    setActiveIndex(0);
    setSubmitting(false);
    if (!threadId) return;
    void loadSuggestions(threadId);
  }, [threadId, loadSuggestions]);

  useEffect(() => {
    const prev = previousConnectionRef.current;
    previousConnectionRef.current = connectionState;
    if (prev === "reconnecting" && connectionState === "connected" && threadId) {
      void loadSuggestions(threadId);
    }
  }, [connectionState, threadId, loadSuggestions]);

  useRealtime(SUGGESTIONS_CHANGED_CHANNEL, (payload) => {
    if (!threadId) return;
    const data = payload as SuggestionSignalPayload | null | undefined;
    if (!data?.threadId || data.threadId === threadId) {
      void loadSuggestions(threadId);
    }
  });

  const clearSuggestions = useCallback(async (accepted?: string) => {
    if (!threadId) return;
    requestSeqRef.current += 1;
    setState((prev) =>
      prev ? { ...prev, status: "idle", suggestions: [], error: null } : null,
    );
    try {
      await rpc.call("dismiss", {
        threadId,
        ...(accepted ? { accepted } : {}),
      });
    } catch {
      // Best-effort clear.
    }
  }, [rpc, threadId]);

  const handleDismiss = useCallback(
    () => clearSuggestions(),
    [clearSuggestions],
  );

  const suggestions = state?.suggestions ?? [];
  const safeIndex =
    suggestions.length > 0 ? activeIndex % suggestions.length : 0;
  const activeSuggestion = suggestions[safeIndex] ?? null;

  const hasContent =
    Boolean(threadId) &&
    !composer.isRunning &&
    (state?.status === "generating" ||
      (state?.status === "ready" && activeSuggestion !== null));

  const isVisible = hasContent && composer.isEmpty;
  const isReadyVisible =
    isVisible && state?.status === "ready" && activeSuggestion !== null;

  const acceptActive = useCallback(
    async (invertClickBehavior = false) => {
      if (!threadId || !activeSuggestion || submitting) return;
      const defaultSend = (state?.clickBehavior ?? "send") === "send";
      const shouldSend = invertClickBehavior ? !defaultSend : defaultSend;

      setSubmitting(true);
      try {
        await applySuggestionToComposer({
          composer,
          suggestion: activeSuggestion,
          shouldSend,
          onAccepted: () => {
            void clearSuggestions(activeSuggestion);
          },
        });
      } finally {
        setSubmitting(false);
      }
    },
    [
      activeSuggestion,
      clearSuggestions,
      composer,
      state?.clickBehavior,
      submitting,
      threadId,
    ],
  );

  const cycleSuggestion = useCallback(
    (delta: number) => {
      if (suggestions.length <= 1) return;
      setActiveIndex(
        (prev) => (prev + delta + suggestions.length) % suggestions.length,
      );
    },
    [suggestions.length],
  );

  // Expose the visible suggestion to the commands listed in Settings → Keyboard.
  useEffect(() => {
    if (!isReadyVisible || !threadId) return;
    const entry: VisibleSuggestion = {
      threadId,
      count: suggestions.length,
      accept: acceptActive,
      cycle: cycleSuggestion,
      dismiss: handleDismiss,
      hasFocus: () =>
        findComposerInputElement(anchorRef.current)?.contains(
          document.activeElement,
        ) ?? false,
    };
    visibleSuggestions.add(entry);
    return () => {
      visibleSuggestions.delete(entry);
    };
  }, [
    isReadyVisible,
    threadId,
    suggestions.length,
    acceptActive,
    cycleSuggestion,
    handleDismiss,
  ]);

  // Tab / Shift+Tab / Esc stay built in: bb commands cannot default to bare keys.
  useEffect(() => {
    if (!isReadyVisible) return;
    const inputEl = findComposerInputElement(anchorRef.current);
    if (!inputEl) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || !composer.isEmpty || composer.isRunning) return;

      if (
        event.key === "Tab" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        void acceptActive(event.shiftKey);
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        void handleDismiss();
        return;
      }

    };

    inputEl.addEventListener("keydown", onKeyDown, true);
    return () => {
      inputEl.removeEventListener("keydown", onKeyDown, true);
    };
  }, [
    isReadyVisible,
    composer.isEmpty,
    composer.isRunning,
    acceptActive,
    handleDismiss,
  ]);

  const nextShortcut = experimental_useCommandShortcut("next-suggestion");
  const previousShortcut = experimental_useCommandShortcut("previous-suggestion");

  const defaultSend = state?.clickBehavior === "send";
  const hint = defaultSend
    ? "Click or press Tab to send · Shift+click or Shift+Tab to edit"
    : "Click or press Tab to fill · Shift+click or Shift+Tab to send";

  const handleTap = (event: MouseEvent<HTMLButtonElement>) => {
    void acceptActive(event.shiftKey);
  };

  // Always render the zero-height anchor so flow height is invariant (0px).
  return (
    <div
      ref={anchorRef}
      data-bb-plugin={pluginId}
      data-bb-plugin-root
      data-testid="next-message-anchor"
      className="relative h-0 w-full overflow-visible"
    >
      {hasContent ? (
        <div
          data-testid="next-message-floating"
          aria-hidden={!isVisible}
          aria-label="Next message suggestion"
          className={`pointer-events-none absolute inset-x-0 -bottom-1 z-20 flex justify-start px-0.5 transition-opacity duration-150 ease-out ${
            isVisible ? "opacity-100" : "opacity-0"
          }`}
        >
          {state?.status === "generating" ? (
            <div className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border/70 bg-card/95 px-2.5 text-[11px] text-muted-foreground shadow-sm backdrop-blur-sm">
              <Icon name="Sparkles" className="size-3 shrink-0 opacity-75" />
              <span>Thinking of a reply…</span>
            </div>
          ) : activeSuggestion ? (
            <div
              className={`inline-flex h-6 max-w-full items-center gap-1 overflow-hidden rounded-full border border-border/90 bg-card/95 pl-2.5 pr-1 shadow-sm backdrop-blur-sm transition-colors hover:border-foreground/25 ${
                isVisible ? "pointer-events-auto" : "pointer-events-none"
              }`}
            >
              {/* Left of the text so they stay put as the suggestion's width changes. */}
              {suggestions.length > 1 ? (
                <div className="-ml-1.5 flex h-full shrink-0 items-center">
                  {(
                    [
                      ["Previous suggestion", "ChevronLeft", -1, previousShortcut],
                      ["Next suggestion", "ChevronRight", 1, nextShortcut],
                    ] as const
                  ).map(([label, icon, delta, shortcut]) => (
                    <button
                      key={label}
                      type="button"
                      tabIndex={isVisible ? 0 : -1}
                      disabled={!isVisible || submitting || composer.isSubmitting}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => cycleSuggestion(delta)}
                      className="inline-flex h-full w-6 items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      aria-label={label}
                      aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
                      title={`${label}${shortcut ? ` (${shortcut.label})` : ""} · ${safeIndex + 1} of ${suggestions.length}`}
                    >
                      <Icon name={icon} className="size-3" />
                    </button>
                  ))}
                </div>
              ) : null}
              <button
                type="button"
                tabIndex={isVisible ? 0 : -1}
                disabled={!isVisible || submitting || composer.isSubmitting}
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleTap}
                title={hint}
                className="group flex h-full min-w-0 items-center gap-1.5 text-left text-xs text-foreground transition-colors disabled:pointer-events-none disabled:opacity-50"
              >
                <Icon
                  name="Sparkles"
                  className="size-3 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
                />
                <span className="truncate">{activeSuggestion}</span>
              </button>

              <div className="flex h-full shrink-0 items-center">
                <button
                  type="button"
                  tabIndex={isVisible ? 0 : -1}
                  disabled={!isVisible || submitting || composer.isSubmitting}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleTap}
                  title={hint}
                  className="inline-flex h-full items-center gap-1 bg-accent/60 px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-50"
                >
                  <span className="hidden sm:inline">Tab</span>
                  <span className="sm:hidden">
                    {defaultSend ? "Send" : "Fill"}
                  </span>
                  {defaultSend ? (
                    <Icon name="CornerDownLeft" className="size-3 shrink-0" />
                  ) : null}
                </button>

                <button
                  type="button"
                  tabIndex={isVisible ? 0 : -1}
                  disabled={!isVisible}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void handleDismiss()}
                  className="inline-flex h-full w-6 items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  aria-label="Dismiss suggestion"
                  title="Dismiss (Esc)"
                >
                  <Icon name="X" className="size-3" />
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "provider-model",
    title: "Provider & model",
    description:
      "Choose a fast Codex (Luna) or Claude Code (Haiku) model—or any other installed BB provider.",
    component: NextMessageSettingsSection,
  });

  app.slots.settingsSection({
    id: "memory",
    title: "Memory",
    description:
      "What Next Message has learned about how you reply, saved per project.",
    component: MemorySettingsSection,
  });

  app.composer.customize({
    id: "next-message-composer",
    scopes: ["thread"],
    banners: [
      {
        id: "next-message-suggestions",
        chrome: "bare",
        component: NextMessageBanner,
      },
    ],
    plusMenu: [
      {
        id: "suggest-next-message",
        label: "Suggest next message",
        description: "Generate quick follow-up replies from recent context",
        icon: "Sparkles",
        disabled: (composer) =>
          composer.scope.kind !== "thread" || composer.isRunning,
        run: async ({ composer, sdk }) => {
          if (composer.scope.kind !== "thread") return;
          try {
            const result = await sdk.plugins.callRpc({
              pluginId: "next-message",
              method: "regenerate",
              input: { threadId: composer.scope.threadId },
              outputSchema: threadSuggestionsSchema,
            });
            if (result.status === "error") {
              throw new Error(result.error ?? "Suggestion failed");
            }
          } catch (error) {
            experimental_showErrorToast({
              error,
              fallbackMessage: "Could not generate next-message suggestions",
            });
          }
        },
      },
    ],
  });

  const registerSuggestionCommand = (command: {
    id: string;
    title: string;
    defaultShortcut?: PluginCommandShortcut;
    minCount?: number;
    run: (suggestion: VisibleSuggestion) => void | Promise<void>;
  }) =>
    app.composer.experimental_registerCommand({
      id: command.id,
      title: command.title,
      ...(command.defaultShortcut
        ? { defaultShortcut: command.defaultShortcut }
        : {}),
      scopes: ["thread"],
      // While false, the key falls through and types normally.
      isAvailable: ({ composer }) =>
        (findVisibleSuggestion(composer)?.count ?? 0) >=
        (command.minCount ?? 1),
      run: async ({ composer }) => {
        const suggestion = findVisibleSuggestion(composer);
        if (suggestion) await command.run(suggestion);
      },
    });

  registerSuggestionCommand({
    id: "next-suggestion",
    title: "Next Message: next suggestion",
    defaultShortcut: { key: "]", alt: true },
    minCount: 2,
    run: (suggestion) => suggestion.cycle(1),
  });
  registerSuggestionCommand({
    id: "previous-suggestion",
    title: "Next Message: previous suggestion",
    defaultShortcut: { key: "[", alt: true },
    minCount: 2,
    run: (suggestion) => suggestion.cycle(-1),
  });
  registerSuggestionCommand({
    id: "accept-next-message",
    title: "Next Message: accept suggestion",
    run: (suggestion) => suggestion.accept(false),
  });
  registerSuggestionCommand({
    id: "accept-next-message-alternate",
    title: "Next Message: accept suggestion the other way (fill or send)",
    run: (suggestion) => suggestion.accept(true),
  });
  registerSuggestionCommand({
    id: "dismiss-suggestion",
    title: "Next Message: dismiss suggestion",
    run: (suggestion) => suggestion.dismiss(),
  });
});
