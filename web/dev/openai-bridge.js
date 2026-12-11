/**
 * Mock `window.openai` for local widget development (injected by scripts/dev-widget.ts).
 *
 * The dev server puts this script right after <head>, before any widget script, preceded by
 *   window.__OPENAI_MOCK_INIT__ = { slot, subject, globals: { toolOutput, widgetState, theme, ... } };
 * so every global is already set when the widget's own code first reads `window.openai`.
 *
 * It mimics the ChatGPT Apps SDK host:
 *   - globals: toolInput, toolOutput, toolResponseMetadata, widgetState, theme, displayMode,
 *     maxHeight, locale, userAgent, safeArea
 *   - callTool(name, args)        -> POST /api/call, resolves { content, structuredContent, isError, _meta }
 *   - setWidgetState(state)       -> stored on window.openai.widgetState and sent to the harness
 *   - sendFollowUpMessage({prompt}), requestDisplayMode({mode}), openExternal({href}),
 *     notifyIntrinsicHeight(h), requestClose() -> postMessage to the harness (parent page)
 *   - when the harness changes globals, fields update and window gets
 *     CustomEvent("openai:set_globals", { detail: { globals: { ...changed } } }), as in ChatGPT.
 *
 * Messages to the parent:   { source: "openai-mock", slot, type, payload }
 * Messages from the parent: { source: "openai-harness", type: "set_globals", globals }
 *                           { source: "openai-harness", type: "set_subject", subject }
 */
(function () {
  "use strict";
  var init = window.__OPENAI_MOCK_INIT__ || {};
  var slot = init.slot == null ? null : init.slot;
  var subject = init.subject || "dev-user";
  var g = init.globals || {};

  function post(type, payload) {
    try {
      window.parent.postMessage({ source: "openai-mock", slot: slot, type: type, payload: payload }, "*");
    } catch (e) {
      /* no parent (opened directly): ignore */
    }
  }

  var openai = {
    // ---- globals (ChatGPT sets these before the widget runs) ----
    toolInput: g.toolInput != null ? g.toolInput : {},
    toolOutput: g.toolOutput != null ? g.toolOutput : null,
    toolResponseMetadata: g.toolResponseMetadata != null ? g.toolResponseMetadata : null,
    widgetState: g.widgetState != null ? g.widgetState : null,
    theme: g.theme || "light",
    displayMode: g.displayMode || "inline",
    maxHeight: g.maxHeight != null ? g.maxHeight : 720,
    locale: g.locale || "en-US",
    userAgent: g.userAgent || { device: { type: "desktop" }, capabilities: { hover: true, touch: false } },
    safeArea: g.safeArea || { insets: { top: 0, bottom: 0, left: 0, right: 0 } },

    // ---- methods ----
    callTool: function (name, args) {
      var started = performance.now();
      args = args || {};
      return fetch("/api/call", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name, arguments: args, subject: subject }),
      })
        .then(function (res) {
          return res.json().then(function (body) {
            if (!res.ok) throw new Error(body && body.error ? body.error : "callTool failed: HTTP " + res.status);
            return body;
          });
        })
        .then(
          function (result) {
            var out = {
              content: result.content || [],
              structuredContent: result.structuredContent,
              isError: !!result.isError,
              _meta: result._meta,
            };
            post("callTool", { name: name, args: args, ms: Math.round(performance.now() - started), isError: out.isError, result: out });
            return out;
          },
          function (err) {
            post("callTool", { name: name, args: args, ms: Math.round(performance.now() - started), isError: true, error: String(err && err.message ? err.message : err) });
            throw err;
          },
        );
    },
    setWidgetState: function (state) {
      openai.widgetState = state;
      post("setWidgetState", state);
      return Promise.resolve();
    },
    sendFollowUpMessage: function (opts) {
      post("sendFollowUpMessage", { prompt: opts && opts.prompt != null ? String(opts.prompt) : "" });
      return Promise.resolve();
    },
    requestDisplayMode: function (opts) {
      var mode = (opts && opts.mode) || "inline";
      post("requestDisplayMode", { mode: mode });
      return Promise.resolve({ mode: mode });
    },
    openExternal: function (opts) {
      post("openExternal", { href: opts && opts.href });
    },
    notifyIntrinsicHeight: function (height) {
      post("notifyIntrinsicHeight", { height: Number(height) });
    },
    requestClose: function () {
      post("requestClose", {});
    },
  };

  window.openai = openai;

  window.addEventListener("message", function (e) {
    if (e.source !== window.parent) return;
    var d = e.data;
    if (!d || d.source !== "openai-harness") return;
    if (d.type === "set_subject") {
      subject = d.subject || subject;
      return;
    }
    if (d.type === "set_globals" && d.globals) {
      var changed = {};
      for (var k in d.globals) {
        if (!Object.prototype.hasOwnProperty.call(d.globals, k)) continue;
        openai[k] = d.globals[k];
        changed[k] = d.globals[k];
      }
      window.dispatchEvent(new CustomEvent("openai:set_globals", { detail: { globals: changed } }));
    }
  });
})();
