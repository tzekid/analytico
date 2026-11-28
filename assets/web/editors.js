import { createChange, createReorder, definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/web";
import { $, $$, debounce, mount, message } from "./dom.js";

const items = (root) => Array.from(root.children).filter((node) => node.matches("[data-step], .dash-tile"));
const keyOf = (node) => node.dataset.key || (node.dataset.reorderKey ||= crypto.randomUUID());

const sortable = definePrimitive({
  name: "report-order",
  options: { defaultValue: "list", onValueChange: "callback", orientation: "string" },
  state: (options) => ({ value: options.defaultValue || [], moving: null }),
  api: (context) => {
    const change = createChange(context);
    const reorder = createReorder(context, {
      slot: "item", key: "value", draft: "moving",
      orientation: () => context.options().orientation || "vertical",
      set: (value, details) => change("value", value, details),
    });
    return {
      reorder,
      sync(value) {
        const current = context.store.get().value;
        if (current.length !== value.length || value.some((key) => !current.includes(key))) {
          reorder.cancel();
          context.store.set({ value });
        }
      },
      move: (key, index) => reorder.move(key, index),
    };
  },
  slots: (slot) => ({ root: slot({}) }),
  agent: { actions: [] },
});

createParts(sortable, {
  root: {
    tag: "an-reorder",
    display: "block",
    options: (el) => ({ defaultValue: items(el).map(keyOf) }),
    render(el, instance) {
      const bindings = new Map();
      const controller = new AbortController();
      const { signal } = controller;
      const reorder = instance.api.reorder;
      function bind() {
        const nodes = items(el);
        for (const [node, cleanup] of bindings) if (!nodes.includes(node)) { cleanup(); bindings.delete(node); }
        for (const node of nodes) {
          if (bindings.has(node)) continue;
          const handle = $("[data-drag]", node);
          if (!handle) continue;
          const key = keyOf(node);
          handle.setAttribute("aria-description", "Space to pick up, arrow keys to move, Space to drop, Escape to cancel.");
          const name = $("h2, h3, .card-title", node)?.textContent || $("input[name=match]", node)?.value || "step";
          handle.setAttribute("aria-label", `Move ${name}`);
          const local = new AbortController();
          handle.addEventListener("keydown", (event) => reorder.keydown(event, key), { signal: local.signal });
          handle.addEventListener("pointerdown", (event) => reorder.pointerdown(event, key), { signal: local.signal });
          const unbind = reorder.bind(node, { key, props: {} });
          bindings.set(node, () => { local.abort(); unbind(); });
        }
        instance.api.sync(nodes.map(keyOf));
      }
      function render() {
        const state = instance.get();
        const nodes = new Map(items(el).map((node) => [keyOf(node), node]));
        const active = document.activeElement;
        let cursor = el.firstElementChild;
        for (const key of reorder.order(state)) {
          const node = nodes.get(key);
          if (!node) continue;
          if (node !== cursor) el.insertBefore(node, cursor);
          cursor = node.nextElementSibling;
          node.toggleAttribute("data-grabbed", reorder.moving(state, key));
          node.toggleAttribute("data-dragging", reorder.dragging(state, key));
        }
        if (active?.isConnected && el.contains(active) && document.activeElement !== active) active.focus({ preventScroll: true });
      }
      const unsubscribe = instance.subscribe(render);
      const observer = new MutationObserver(bind);
      observer.observe(el, { childList: true });
      el.addEventListener("dragstart", (event) => event.preventDefault(), { signal });
      bind();
      render();
      return () => {
        controller.abort();
        observer.disconnect();
        unsubscribe();
        for (const cleanup of bindings.values()) cleanup();
      };
    },
  },
});

export function renumber(builder) {
  $$("[data-steps] [data-step]", builder).forEach((row, index) => {
    $(".step-num", row).textContent = String(index + 1);
    const kind = $("select", row).value;
    const input = $("input", row);
    input.setAttribute("list", kind === "path" ? "funnel-paths" : "funnel-events");
    input.placeholder = kind === "path" ? "/pricing" : "signup";
  });
}

const autosaves = new WeakMap();
export function funnelChanged(builder) {
  renumber(builder);
  if (!builder.hasAttribute("data-autosave")) return;
  if (!autosaves.has(builder)) {
    const save = debounce(() => {
      const filled = $$("[data-steps] input", builder).filter((input) => input.value.trim()).length;
      if (builder.isConnected && filled >= 2) builder.requestSubmit();
    }, 700);
    autosaves.set(builder, save);
    mount(builder, (signal) => signal.addEventListener("abort", () => save.cancel(), { once: true }));
  }
  autosaves.get(builder)();
}

const saves = new WeakMap();
export function dashboardSaved() {
  return saves.get($("form[data-dashboard][data-editing]")) || Promise.resolve();
}

export function saveDashboard() {
  const form = $("form[data-dashboard][data-editing]");
  if (!form) return Promise.resolve();
  const keys = $$("[data-tiles] .dash-tile").map((tile) => tile.dataset.key);
  const status = $("[data-saved]");
  message(status, "Saving…");
  const previous = saves.get(form) || Promise.resolve();
  const save = previous.catch(() => {}).then(async () => {
    const response = await fetch(form.action, { method: "POST", body: new URLSearchParams({ widgets: keys.join(",") }), headers: { accept: "application/json" } });
    if (!response.ok || response.redirected || !(response.headers.get("content-type") || "").startsWith("application/json")) throw new Error(`Save failed (${response.status})`);
    if ((await response.json()).ok !== true) throw new Error("Dashboard was not saved.");
    form.elements.widgets.value = keys.join(",");
  });
  saves.set(form, save);
  save.then(() => {
    if (saves.get(form) === save && form.isConnected) message(status, "Saved");
  }).catch(() => {
    if (saves.get(form) !== save || !form.isConnected || !status) return;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "link";
    retry.textContent = "Retry";
    retry.addEventListener("click", () => saveDashboard());
    status.replaceChildren(document.createTextNode("Couldn’t save. "), retry);
    status.hidden = false;
  });
  return save;
}

document.addEventListener("valuechange", (event) => {
  if (!event.target.matches("an-reorder")) return;
  queueMicrotask(() => {
    const builder = event.target.closest("[data-funnel-builder]");
    if (builder) funnelChanged(builder);
    else if (event.target.matches("[data-tiles]")) saveDashboard();
  });
}, true);
