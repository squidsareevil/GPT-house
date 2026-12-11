/**
 * The only file that talks to ChatGPT.
 *
 * ChatGPT renders our widget as an MCP App (resource mimeType `text/html;profile=mcp-app`).
 * The host waits for the widget to open the MCP Apps postMessage bridge with `ui/initialize`
 * and `ui/notifications/initialized`; a widget that never does shows "This app timed out".
 * So this file always opens that bridge, and gets tool results, theme and display mode from it.
 *
 * `window.openai` (the older Apps SDK API, and the mock in web/dev) is still used when present:
 * for each global and call, window.openai wins and the bridge is the fallback.
 */
import { useEffect, useState } from "preact/hooks";
import type { ToolOutput } from "./contract";

export type Theme = "light" | "dark";
export type DisplayMode = "inline" | "fullscreen" | "pip";

interface OpenAiGlobals {
  toolOutput: ToolOutput | null;
  widgetState: unknown;
  theme: Theme;
  displayMode: DisplayMode;
  maxHeight: number;
  locale: string;
}

interface CallToolResult {
  structuredContent?: unknown;
  content?: { type: string; text?: string }[];
  isError?: boolean;
}

interface OpenAiApi extends Partial<OpenAiGlobals> {
  callTool(name: string, args: Record<string, unknown>): Promise<CallToolResult>;
  sendFollowUpMessage(args: { prompt: string }): Promise<void>;
  setWidgetState(state: unknown): Promise<void> | void;
  requestDisplayMode(args: { mode: DisplayMode }): Promise<{ mode: DisplayMode }>;
  notifyIntrinsicHeight?(height: number): void;
}

declare global {
  interface Window {
    openai?: OpenAiApi;
  }
}

const SET_GLOBALS = "openai:set_globals";

// ---------------------------------------------------------------------------
// MCP Apps bridge (JSON-RPC 2.0 over postMessage with the parent window)
// ---------------------------------------------------------------------------

const PROTOCOL_VERSION = "2026-01-26";
const APP_INFO = { name: "austin-home-finder", version: "1.0.0" };

/** Globals learned over the bridge. Read after window.openai's. */
const bridgeGlobals: Partial<OpenAiGlobals> = {};
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let nextId = 1;
const embedded = typeof window !== "undefined" && window.parent && window.parent !== window;

function post(msg: Record<string, unknown>): void {
  if (embedded) window.parent.postMessage({ jsonrpc: "2.0", ...msg }, "*");
}

function rpc<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  if (!embedded) return Promise.reject(new Error("Not running inside a host."));
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    post({ id, method, params });
  });
}

function notify(method: string, params: Record<string, unknown> = {}): void {
  post({ method, params });
}

/** Store globals that came over the bridge and tell useHostGlobal hooks, like ChatGPT's own event. */
function setBridgeGlobals(globals: Partial<OpenAiGlobals>): void {
  Object.assign(bridgeGlobals, globals);
  window.dispatchEvent(new CustomEvent(SET_GLOBALS, { detail: { globals } }));
}

/** Map an MCP Apps hostContext (theme, displayMode, containerDimensions, locale) to our globals. */
function fromHostContext(ctx: unknown): Partial<OpenAiGlobals> {
  const c = (ctx ?? {}) as {
    theme?: Theme;
    displayMode?: DisplayMode;
    locale?: string;
    containerDimensions?: { maxHeight?: number };
  };
  const out: Partial<OpenAiGlobals> = {};
  if (c.theme === "light" || c.theme === "dark") out.theme = c.theme;
  if (c.displayMode) out.displayMode = c.displayMode;
  if (c.locale) out.locale = c.locale;
  if (typeof c.containerDimensions?.maxHeight === "number") out.maxHeight = c.containerDimensions.maxHeight;
  return out;
}

function onMessage(event: MessageEvent): void {
  if (event.source !== window.parent) return;
  const msg = event.data as {
    jsonrpc?: string;
    id?: number | string;
    method?: string;
    params?: Record<string, unknown>;
    result?: unknown;
    error?: { message?: string };
  };
  if (!msg || msg.jsonrpc !== "2.0") return;

  // Response to one of our requests.
  if (msg.id != null && !msg.method) {
    const p = pending.get(msg.id as number);
    if (!p) return;
    pending.delete(msg.id as number);
    if (msg.error) p.reject(new Error(msg.error.message ?? "Host error"));
    else p.resolve(msg.result);
    return;
  }

  switch (msg.method) {
    case "ui/notifications/tool-result": {
      const result = (msg.params ?? {}) as CallToolResult;
      const output = (result.structuredContent ?? null) as ToolOutput | null;
      if (output) setBridgeGlobals({ toolOutput: output });
      break;
    }
    case "ui/notifications/host-context-changed":
      setBridgeGlobals(fromHostContext(msg.params));
      break;
    default:
      // Requests from the host we don't handle (e.g. ui/resource-teardown): answer so it doesn't wait.
      if (msg.id != null && msg.method) post({ id: msg.id, result: {} });
  }
}

const bridgeReady: Promise<void> = (async () => {
  if (!embedded) return;
  window.addEventListener("message", onMessage);
  try {
    const result = (await rpc("ui/initialize", {
      appInfo: APP_INFO,
      appCapabilities: {},
      protocolVersion: PROTOCOL_VERSION,
    })) as { hostContext?: unknown } | undefined;
    setBridgeGlobals(fromHostContext(result?.hostContext));
    notify("ui/notifications/initialized", {});
  } catch {
    // A host without the bridge (e.g. the local dev harness) never answers or refuses; window.openai covers it.
  }
})();

/** True when window.openai provides this method (ChatGPT's compatibility API or the dev mock). */
function legacy(): OpenAiApi | undefined {
  return typeof window !== "undefined" ? window.openai : undefined;
}

function readGlobal<K extends keyof OpenAiGlobals>(key: K): OpenAiGlobals[K] | undefined {
  return (legacy()?.[key] ?? bridgeGlobals[key]) as OpenAiGlobals[K] | undefined;
}

// ---------------------------------------------------------------------------
// Public API used by the rest of the widget
// ---------------------------------------------------------------------------

/** Read one host global and re-render when it changes. */
export function useHostGlobal<K extends keyof OpenAiGlobals>(key: K): OpenAiGlobals[K] | undefined {
  const [value, setValue] = useState<OpenAiGlobals[K] | undefined>(() => readGlobal(key));
  useEffect(() => {
    const onChange = (e: Event) => {
      const globals = (e as CustomEvent<{ globals: Partial<OpenAiGlobals> }>).detail?.globals;
      if (globals && key in globals) setValue(readGlobal(key) ?? (globals[key] as OpenAiGlobals[K]));
    };
    window.addEventListener(SET_GLOBALS, onChange);
    // The global may have landed between the first render and this effect.
    setValue(readGlobal(key));
    return () => window.removeEventListener(SET_GLOBALS, onChange);
  }, [key]);
  return value;
}

export class ToolError extends Error {}

async function rawCallTool(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
  const o = legacy();
  if (o?.callTool) return o.callTool(name, args);
  await bridgeReady;
  return rpc<CallToolResult>("tools/call", { name, arguments: args });
}

/** Call one of our MCP tools and return its structuredContent. Throws ToolError on isError. */
export async function callTool<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await rawCallTool(name, args);
  const data = (res?.structuredContent ?? res) as T & { error?: string };
  if (res?.isError) {
    throw new ToolError(data?.error ?? res.content?.[0]?.text ?? "Something went wrong.");
  }
  return data;
}

export const host = {
  initialOutput: (): ToolOutput | null => readGlobal("toolOutput") ?? null,
  initialWidgetState: <T>(): T | null => (legacy()?.widgetState as T) ?? null,
  /** Only window.openai keeps widget state; without it the card starts fresh on reload. */
  setWidgetState: (state: unknown) => void legacy()?.setWidgetState?.(state),
  /** Sends a message as the user, so the model takes the next turn (used for "new batch"). */
  sendFollowUp: async (prompt: string) => {
    const o = legacy();
    if (o?.sendFollowUpMessage) return o.sendFollowUpMessage({ prompt });
    await bridgeReady;
    await rpc("ui/message", { role: "user", content: [{ type: "text", text: prompt }] });
  },
  requestDisplayMode: async (mode: DisplayMode) => {
    try {
      const o = legacy();
      if (o?.requestDisplayMode) await o.requestDisplayMode({ mode });
      else {
        await bridgeReady;
        const res = (await rpc("ui/request-display-mode", { mode })) as { mode?: DisplayMode } | undefined;
        setBridgeGlobals({ displayMode: res?.mode ?? mode });
      }
    } catch {
      // Older hosts may refuse; the widget still works in the current mode.
    }
  },
  notifyHeight: (h: number) => {
    const o = legacy();
    if (o?.notifyIntrinsicHeight) o.notifyIntrinsicHeight(h);
    else notify("ui/notifications/size-changed", { height: h });
  },
};
