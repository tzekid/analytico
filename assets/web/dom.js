export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
export const number = (value) => Math.round(value).toLocaleString("en-US");
export const here = () => location.pathname + location.search;

export function debounce(fn, wait) {
  let timer;
  const run = (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), wait); };
  run.cancel = () => clearTimeout(timer);
  return run;
}

export async function getJson(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return response.json();
}

const controllers = new Map();
const roots = "ui-menu, ui-menu-trigger[for], ui-command, ui-autocomplete, ui-calendar, an-reorder, an-report-view";
export const serverMarkup = new WeakMap();

export function prepareControls(root) {
  if (root.matches?.(roots)) serverMarkup.set(root, root.outerHTML);
  root.querySelectorAll?.(roots).forEach((node) => serverMarkup.set(node, node.outerHTML));
  // The SDK replaces these native behaviors after upgrade; plain HTML keeps them.
  root.querySelectorAll?.("ui-menu-trigger button[popovertarget]").forEach((node) => node.removeAttribute("popovertarget"));
  root.querySelectorAll?.("ui-menu-content[as-child] > [popover]").forEach((node) => node.removeAttribute("popover"));
}

export function invalidateControl(node) {
  for (let parent = node; parent; parent = parent.parentElement) {
    if (serverMarkup.has(parent)) serverMarkup.set(parent, "");
  }
}

export function replaceControl(from, to) {
  const active = document.activeElement;
  const editing = from.matches("an-reorder") && from.dataset.context === to.dataset.context && from.contains(active);
  const fields = "input, select, textarea, button, a[href]";
  const index = editing ? $$(fields, from).indexOf(active) : -1;
  const selection = editing && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
  prepareControls(to);
  from.replaceWith(to);
  const next = index >= 0 ? $$(fields, to)[index] : null;
  if (next && next.tagName === active?.tagName && next.getAttribute("name") === active?.getAttribute("name")) {
    next.focus({ preventScroll: true });
    if (selection) next.setSelectionRange(...selection);
  }
}

export function mount(node, setup, key = "control") {
  if (!controllers.has(node)) controllers.set(node, new Map());
  const owned = controllers.get(node);
  if (owned.has(key)) return;
  const controller = new AbortController();
  owned.set(key, controller);
  setup(controller.signal);
}

export function disposeDetached() {
  for (const [node, owned] of controllers) {
    if (!node.isConnected) {
      for (const controller of owned.values()) controller.abort();
      controllers.delete(node);
    }
  }
}

export function message(node, text) {
  if (!node) return;
  node.textContent = text;
  node.hidden = !text;
}
