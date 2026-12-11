/**
 * The only file that talks to ChatGPT. Wraps `window.openai` (Apps SDK) in a small typed API
 * and a Preact hook that re-renders when ChatGPT changes a global (theme, display mode, tool output).
 *
 * Every other module imports from here, so a different host (for example the MCP Apps
 * postMessage bridge) would only need a new implementation of this file.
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

function openai(): OpenAiApi {
  if (!window.openai) throw new Error("This widget runs inside ChatGPT (window.openai is missing).");
  return window.openai;
}

/** Read one ChatGPT global and re-render when it changes. */
export function useHostGlobal<K extends keyof OpenAiGlobals>(key: K): OpenAiGlobals[K] | undefined {
  const read = () => window.openai?.[key] as OpenAiGlobals[K] | undefined;
  const [value, setValue] = useState<OpenAiGlobals[K] | undefined>(read);
  useEffect(() => {
    const onChange = (e: Event) => {
      const globals = (e as CustomEvent<{ globals: Partial<OpenAiGlobals> }>).detail?.globals;
      if (globals && key in globals) setValue(globals[key] as OpenAiGlobals[K]);
    };
    window.addEventListener(SET_GLOBALS, onChange);
    // The global may have landed between the first render and this effect.
    setValue(read());
    return () => window.removeEventListener(SET_GLOBALS, onChange);
  }, [key]);
  return value;
}

export class ToolError extends Error {}

/** Call one of our MCP tools and return its structuredContent. Throws ToolError on isError. */
export async function callTool<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await openai().callTool(name, args);
  const data = (res?.structuredContent ?? res) as T & { error?: string };
  if (res?.isError) {
    throw new ToolError(data?.error ?? res.content?.[0]?.text ?? "Something went wrong.");
  }
  return data;
}

export const host = {
  initialOutput: (): ToolOutput | null => window.openai?.toolOutput ?? null,
  initialWidgetState: <T>(): T | null => (window.openai?.widgetState as T) ?? null,
  setWidgetState: (state: unknown) => void openai().setWidgetState(state),
  /** Sends a message as the user, so the model takes the next turn (used for "new batch"). */
  sendFollowUp: (prompt: string) => openai().sendFollowUpMessage({ prompt }),
  requestDisplayMode: async (mode: DisplayMode) => {
    try {
      await openai().requestDisplayMode({ mode });
    } catch {
      // Older hosts may refuse; the widget still works in the current mode.
    }
  },
  notifyHeight: (h: number) => window.openai?.notifyIntrinsicHeight?.(h),
};
