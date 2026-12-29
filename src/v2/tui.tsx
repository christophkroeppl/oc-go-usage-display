/** @jsxImportSource @opentui/solid */
// OpenCode Go usage plugin for opencode v2 (TUI half).
//
// v2 slot claims are painted exactly once: the host builds the claim's element
// at mount and never repaints on a plugin signal write (the plugin and the host
// run separate reactive graphs), but it does call `render` again whenever the
// slot input changes. Everything here is built from plain values captured at
// paint time; a changed visible output repaints by disposing the claim and
// registering a new one, and a changed session is served by the existing
// claim's next render, which builds that session's paint for its own surface.
//
// The mounted slot input is the only trustworthy source of the active session:
// `ui.router.current()` reports `home` while a session is on screen. Each
// surface tracks the session its own renders report -- never the other's.
//
// Theme: `ctx.theme` is a `ResolvedTheme` (`text.base`, `text.muted`,
// `text.feedback.error.base`, ...) holding `Color` objects rather than the v1
// flat `TuiThemeCurrent` strings. It is re-adapted on every sidebar paint into
// the shape the shared renderers already take (OpenTUI accepts those `Color`
// objects directly); a changed used colour forces a repaint, while a freshly
// allocated but equal colour does not.

import { Plugin } from "@opencode/plugin/tui";
import { For } from "solid-js";
import {
  createCollapseState,
  createUsageStore,
  GoStatusline,
  GoUsageBlock,
  KV_DISPLAY_KEY,
  MeterBar,
  resolveSurfaceSelection,
  SectionHeader,
} from "../tui-shared.js";
import type { UsagePanelApi, UsageStore } from "../tui-shared.js";
import type { TuiTheme, TuiThemeCurrent } from "@opencode-ai/plugin/tui";
import {
  modelDisplayName,
  shortModelName,
  weightGoModels,
  buildModelMixSummary,
  buildGoModelFooters,
  buildPlanRows,
  formatPercentCell,
  formatStatusline,
  meterSeverityForPercent,
  isGoUsageProvider,
} from "../tui-helpers.js";
import type { GoModelWeights } from "../tui-helpers.js";
import { relevantReset, providerIdFromMessages, isSnapshotEmpty } from "../helpers.js";
import {
  MODELS_EMPTY_LABEL,
  OPENCODE_MODEL_NAME_MAX_CHARS,
  TOP_GO_MODELS_LABEL,
  aggregateModelUsageFromMessages,
  pickHostApiKey,
} from "../shared.js";
import type { UsageSnapshot } from "../shared.js";

const HOST = "opencode" as const;
const TICK_MS = 30_000;
const REPAINT_DEBOUNCE_MS = 400;
const REPAINT_MAX_WAIT_MS = 2_000;

function adaptTheme(source: any): TuiTheme {
  const text = source?.text ?? {};
  const current = {
    text: text.base,
    textMuted: text.muted,
    error: text.feedback?.error?.base,
    warning: text.feedback?.warning?.base,
    success: text.feedback?.success?.base,
    backgroundElement: source?.background?.raised?.base ?? source?.background?.base,
  } as unknown as TuiThemeCurrent;
  return {
    current,
    selected: "",
    has: () => false,
    set: () => false,
    install: async () => {},
    mode: () => "dark",
    ready: true,
  };
}

const unknownColourIds = new WeakMap<object, number>();
let nextUnknownColourId = 1;

function referenceColourKey(value: object): string {
  let id = unknownColourIds.get(value);
  if (id === undefined) {
    id = nextUnknownColourId;
    nextUnknownColourId += 1;
    unknownColourIds.set(value, id);
  }
  return `ref:${id}`;
}

function tryColourKey(read: () => string | null): string {
  try {
    return read() ?? "";
  } catch {
    return "";
  }
}

function colourValueKey(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return `value:${String(value)}`;
  if (value === null || value === undefined) return "";
  const candidate = value as any;
  const fromInts = tryColourKey(() => {
    if (typeof candidate.toInts !== "function") return null;
    const ints = candidate.toInts();
    return Array.isArray(ints) || ArrayBuffer.isView(ints) ? `ints:${Array.from(ints as Iterable<unknown>).join(",")}` : null;
  });
  if (fromInts.length > 0) return fromInts;
  const fromBuffer = tryColourKey(() => {
    const buffer = candidate.buffer;
    return Array.isArray(buffer) || ArrayBuffer.isView(buffer) ? `buffer:${Array.from(buffer as Iterable<unknown>).join(",")}` : null;
  });
  if (fromBuffer.length > 0) return fromBuffer;
  const fromRgb = tryColourKey(() => {
    if (typeof candidate.r !== "number" || typeof candidate.g !== "number" || typeof candidate.b !== "number") return null;
    return `rgb:${candidate.r},${candidate.g},${candidate.b},${typeof candidate.a === "number" ? candidate.a : 1}`;
  });
  if (fromRgb.length > 0) return fromRgb;
  const fromHex = tryColourKey(() => (typeof candidate.hex === "string" && candidate.hex.length > 0 ? `hex:${candidate.hex}` : null));
  if (fromHex.length > 0) return fromHex;
  return typeof value === "object" ? referenceColourKey(value) : "";
}

function themeColourValues(theme: TuiTheme): unknown[] {
  const current = theme.current as any;
  return [current.text, current.textMuted, current.error, current.warning, current.success, current.backgroundElement];
}

function WeightedModelRow(props: { theme: TuiTheme; model: GoModelWeights["models"][number] }) {
  const rounded = Math.round(props.model.share);
  return (
    <box flexDirection="row" gap={1} flexShrink={0}>
      <text fg={props.theme.current.text} wrapMode="none" flexShrink={0}>
        {modelDisplayName(null, props.model.modelID, OPENCODE_MODEL_NAME_MAX_CHARS)}
      </text>
      <MeterBar
        theme={props.theme}
        percent={props.model.share}
        severity={meterSeverityForPercent(rounded)}
      />
      <text fg={props.theme.current.textMuted} wrapMode="none" flexShrink={0}>
        {formatPercentCell(rounded)}
      </text>
    </box>
  );
}

function TopGoModelsSection(props: {
  theme: TuiTheme;
  weights: GoModelWeights;
  expanded: boolean;
  onToggle: () => void;
}) {
  if (props.weights.goModels === 0) {
    return (
      <box flexDirection="column">
        <text fg={props.theme.current.text} wrapMode="none">
          <b>{TOP_GO_MODELS_LABEL}</b>
        </text>
        <text fg={props.theme.current.textMuted} wrapMode="none">
          {MODELS_EMPTY_LABEL}
        </text>
      </box>
    );
  }

  const mix = buildModelMixSummary(
    props.weights.models.map((model) => ({
      name: shortModelName(modelDisplayName(null, model.modelID, OPENCODE_MODEL_NAME_MAX_CHARS)),
      share: model.share,
    })),
  );

  return (
    <box flexDirection="column">
      <SectionHeader
        theme={props.theme}
        label={TOP_GO_MODELS_LABEL}
        expanded={() => props.expanded}
        count={() => props.weights.goModels}
        onToggle={props.onToggle}
      />
      {props.expanded ? (
        <box flexDirection="column" paddingTop={1} paddingLeft={2}>
          <For each={props.weights.models}>
            {(model) => <WeightedModelRow theme={props.theme} model={model} />}
          </For>
          <For each={buildGoModelFooters(props.weights)}>
            {(line) => (
              <text fg={props.theme.current.textMuted} wrapMode="none">
                {line}
              </text>
            )}
          </For>
        </box>
      ) : (
        <text fg={props.theme.current.textMuted} wrapMode="none" paddingLeft={2}>
          {mix}
        </text>
      )}
    </box>
  );
}

function SidebarPanel(props: {
  api: UsagePanelApi;
  theme: TuiTheme;
  snapshot: UsageSnapshot | null;
  weights: GoModelWeights;
  expanded: boolean;
  onToggle: () => void;
}) {
  const theme = props.theme;
  const snapshot = props.snapshot;
  return (
    <box flexDirection="column" gap={1}>
      <GoUsageBlock
        api={props.api}
        theme={theme}
        snapshot={() => snapshot}
        resetLine={() =>
          snapshot === null || snapshot.source === "unavailable" ? null : relevantReset(snapshot)
        }
      />
      <TopGoModelsSection
        theme={theme}
        weights={props.weights}
        expanded={props.expanded}
        onToggle={props.onToggle}
      />
    </box>
  );
}

export default Plugin.define({
  id: "oc-go-usage-display",
  setup(ctx: any) {
    const disposers: Array<() => void> = [];
    const timers: Array<ReturnType<typeof setInterval>> = [];
    let cleaned = false;

    try {
      const kvStore = ctx.storage.memory("oc-go-usage-display", {
        initial: {} as Record<string, unknown>,
      });
      const kv = {
        get<Value = unknown>(key: string, fallback?: Value): Value {
          try {
            const value = (kvStore[0] as any)?.[key];
            return value === undefined ? (fallback as Value) : (value as Value);
          } catch {
            return fallback as Value;
          }
        },
        set(key: string, value: unknown): void {
          try {
            kvStore[1]((draft: any) => {
              draft[key] = value;
            });
          } catch {
            // Collapse state is best-effort persistence only.
          }
        },
      };
      const api: UsagePanelApi = {
        kv,
        client: { app: { log: async () => undefined } },
        credential: {
          read: async () => {
            try {
              return pickHostApiKey(await ctx.client?.credential?.list?.());
            } catch {
              return null;
            }
          },
        },
      };

      const usageStore: UsageStore = createUsageStore(api, HOST);
      const collapse = createCollapseState(api);
      const surfaceApi: UsagePanelApi = {
        ...api,
        kv: {
          ...api.kv,
          get<Value = unknown>(key: string, fallback?: Value): Value {
            if (key === KV_DISPLAY_KEY) return fallback as Value;
            return api.kv.get(key, fallback);
          },
        },
      };
      const surfaces = resolveSurfaceSelection(undefined, surfaceApi, HOST);

      let ready = false;
      let expanded = false;
      let debounceTimer: ReturnType<typeof setTimeout> | null = null;
      let maxWaitTimer: ReturnType<typeof setTimeout> | null = null;

      type SidebarPaint = {
        sessionId: string;
        visible: boolean;
        snapshot: UsageSnapshot | null;
        theme: TuiTheme;
        weights: GoModelWeights;
        key: string;
      };
      type StatuslinePaint = {
        sessionId: string;
        visible: boolean;
        snapshot: UsageSnapshot | null;
        key: string;
      };

      const sidebarSurface = {
        sessionId: "",
        dispose: null as (() => void) | null,
        key: "",
        current: null as SidebarPaint | null,
      };
      const statuslineSurface = {
        sessionId: "",
        dispose: null as (() => void) | null,
        key: "",
        current: null as StatuslinePaint | null,
      };

      function readSessionMessages(sessionId: string): readonly unknown[] {
        if (sessionId.length === 0) return [];
        try {
          return ctx.data?.session?.message?.list(sessionId) ?? [];
        } catch {
          return [];
        }
      }

      function renderedProviderId(sessionId: string, messages?: readonly unknown[]): string | undefined {
        if (sessionId.length === 0) return undefined;
        try {
          const fromMessages = providerIdFromMessages((messages ?? readSessionMessages(sessionId)) as any);
          if (fromMessages !== undefined) return fromMessages;
        } catch {
          // Fall through to the session record.
        }
        try {
          const fromSession = ctx.data?.session?.get?.(sessionId)?.model?.providerID;
          if (typeof fromSession === "string" && fromSession.length > 0) return fromSession;
        } catch {
          // Fall through to the configured model.
        }
        try {
          const configured = ctx.options?.model;
          if (typeof configured === "string" && configured.includes("/")) {
            return configured.split("/")[0];
          }
        } catch {
          // No configured model to fall back to.
        }
        return undefined;
      }

      function authoritativeSessionId(input: any): string {
        const sessionID = input?.sessionID;
        return typeof sessionID === "string" && sessionID.length > 0 ? sessionID : "";
      }

      function planOutputKey(snapshot: UsageSnapshot | null): unknown {
        if (snapshot === null) return "loading";
        if (snapshot.source === "unavailable") return ["unavailable", snapshot.apiError ?? "unavailable"];
        const rows = buildPlanRows(snapshot).map((row) => [row.label, formatPercentCell(row.percent), row.severity]);
        const reset = relevantReset(snapshot);
        return [rows, reset === null ? null : [reset.label, reset.text]];
      }

      function modelsOutputKey(weights: GoModelWeights): unknown {
        if (weights.goModels === 0) return ["empty", MODELS_EMPTY_LABEL];
        if (!expanded) {
          return [
            "collapsed",
            weights.goModels,
            buildModelMixSummary(
              weights.models.map((model) => ({
                name: shortModelName(modelDisplayName(null, model.modelID, OPENCODE_MODEL_NAME_MAX_CHARS)),
                share: model.share,
              })),
            ),
          ];
        }
        return [
          "expanded",
          weights.goModels,
          weights.models.map((model) => [
            modelDisplayName(null, model.modelID, OPENCODE_MODEL_NAME_MAX_CHARS),
            formatPercentCell(model.share),
            meterSeverityForPercent(Math.round(model.share)),
          ]),
          buildGoModelFooters(weights),
        ];
      }

      function buildSidebarPaint(sessionId: string): SidebarPaint {
        const messages = readSessionMessages(sessionId);
        const providerId = renderedProviderId(sessionId, messages);
        const weights = weightGoModels(aggregateModelUsageFromMessages(messages)?.models ?? []);
        const snapshot = usageStore.snapshot();
        const theme = adaptTheme(ctx.theme);
        const colours = themeColourValues(theme);
        const visible =
          sessionId.length > 0 && !collapse.isSidebarCollapsed() && isGoUsageProvider(providerId);
        const key = visible
          ? JSON.stringify(["visible", planOutputKey(snapshot), modelsOutputKey(weights), colours.map(colourValueKey)])
          : "hidden";
        return { sessionId, visible, snapshot, theme, weights, key };
      }

      function buildStatuslinePaint(sessionId: string): StatuslinePaint {
        const messages = readSessionMessages(sessionId);
        const providerId = renderedProviderId(sessionId, messages);
        const snapshot = usageStore.snapshot();
        const visible =
          sessionId.length > 0 && !collapse.isStatuslineCollapsed() && isGoUsageProvider(providerId);
        const key = !visible
          ? "hidden"
          : snapshot === null || isSnapshotEmpty(snapshot)
            ? "blank"
            : formatStatusline(snapshot);
        return { sessionId, visible, snapshot, key };
      }

      function toggleExpanded(): void {
        expanded = !expanded;
        paintSidebar(true);
      }

      function renderSidebar(input: any) {
        const sid = authoritativeSessionId(input);
        if (sid.length === 0) return null;
        if (sid !== sidebarSurface.sessionId) sidebarSurface.sessionId = sid;
        let paint = sidebarSurface.current;
        if (paint === null || paint.sessionId !== sid) {
          try {
            paint = buildSidebarPaint(sid);
          } catch {
            return null;
          }
          sidebarSurface.current = paint;
          sidebarSurface.key = paint.key;
        }
        if (!paint.visible) return null;
        return (
          <SidebarPanel
            api={api}
            theme={paint.theme}
            snapshot={paint.snapshot}
            weights={paint.weights}
            expanded={expanded}
            onToggle={toggleExpanded}
          />
        );
      }

      function renderStatusline(input: any) {
        const sid = authoritativeSessionId(input);
        if (sid.length === 0) return null;
        if (sid !== statuslineSurface.sessionId) statuslineSurface.sessionId = sid;
        let paint = statuslineSurface.current;
        if (paint === null || paint.sessionId !== sid) {
          try {
            paint = buildStatuslinePaint(sid);
          } catch {
            return null;
          }
          statuslineSurface.current = paint;
          statuslineSurface.key = paint.key;
        }
        if (!paint.visible) return null;
        const snapshot = paint.snapshot;
        return <GoStatusline snapshot={() => snapshot} />;
      }

      function paintSidebar(force = false): void {
        if (cleaned || !surfaces.sidebar) return;
        let paint: SidebarPaint;
        try {
          paint = buildSidebarPaint(sidebarSurface.sessionId);
        } catch {
          return;
        }
        if (!force && paint.key === sidebarSurface.key) {
          sidebarSurface.current = paint;
          return;
        }
        sidebarSurface.current = paint;

        try {
          sidebarSurface.dispose?.();
        } catch {
          // Host-owned claim teardown is best-effort.
        }
        sidebarSurface.dispose = null;

        let registered: unknown;
        try {
          registered = ctx.ui.slot({
            append: "sidebar.content",
            render: (input: any) => renderSidebar(input),
          });
        } catch {
          sidebarSurface.key = "";
          sidebarSurface.current = null;
          return;
        }
        sidebarSurface.dispose = typeof registered === "function" ? (registered as () => void) : null;
        sidebarSurface.key = paint.key;
        sidebarSurface.current = paint;
      }

      function paintStatusline(force = false): void {
        if (cleaned || !surfaces.statusline) return;
        let paint: StatuslinePaint;
        try {
          paint = buildStatuslinePaint(statuslineSurface.sessionId);
        } catch {
          return;
        }
        if (!force && paint.key === statuslineSurface.key) {
          statuslineSurface.current = paint;
          return;
        }
        statuslineSurface.current = paint;

        try {
          statuslineSurface.dispose?.();
        } catch {
          // Host-owned claim teardown is best-effort.
        }
        statuslineSurface.dispose = null;

        let registered: unknown;
        try {
          registered = ctx.ui.slot({
            append: "prompt.footer.status",
            render: (input: any) => renderStatusline(input),
          });
        } catch {
          statuslineSurface.key = "";
          statuslineSurface.current = null;
          return;
        }
        statuslineSurface.dispose = typeof registered === "function" ? (registered as () => void) : null;
        statuslineSurface.key = paint.key;
        statuslineSurface.current = paint;
      }

      function paint(): void {
        if (cleaned || !ready) return;
        paintSidebar();
        paintStatusline();
      }

      function clearPaintTimers(): void {
        if (debounceTimer !== null) clearTimeout(debounceTimer);
        if (maxWaitTimer !== null) clearTimeout(maxWaitTimer);
        debounceTimer = null;
        maxWaitTimer = null;
      }

      function fireScheduledPaint(): void {
        clearPaintTimers();
        paint();
      }

      function schedulePaint(): void {
        if (cleaned) return;
        if (debounceTimer !== null) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(fireScheduledPaint, REPAINT_DEBOUNCE_MS);
        if (maxWaitTimer === null) {
          maxWaitTimer = setTimeout(fireScheduledPaint, REPAINT_MAX_WAIT_MS);
        }
      }

      timers.push(setInterval(schedulePaint, TICK_MS));

      try {
        const stop = ctx.data.listen(schedulePaint);
        if (typeof stop === "function") disposers.push(stop);
      } catch {
        // Additive: without data events the panel still refreshes on its timer.
      }

      timers.push(
        setInterval(() => {
          usageStore.refreshSafely();
          schedulePaint();
        }, TICK_MS),
      );

      void usageStore
        .refresh()
        .catch(() => {})
        .then(() => {
          ready = true;
          paint();
        });

      return () => {
        cleaned = true;
        clearPaintTimers();
        for (const timer of timers) clearInterval(timer);
        for (const dispose of disposers) {
          try {
            dispose();
          } catch {
            // Teardown is best-effort.
          }
        }
        try {
          sidebarSurface.dispose?.();
          statuslineSurface.dispose?.();
        } catch {
          // Host-owned claim teardown is best-effort.
        }
      };
    } catch {
      return () => {};
    }
  },
});
