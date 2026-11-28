import "@ui-sdk/web/menu";
import { bindLayer, position } from "@ui-sdk/core";
import { $, mount } from "./dom.js";

export function closePopup(node) {
  if (!node) return;
  const menu = node.closest("ui-menu");
  if (menu) menu.api.close();
  else node.hidePopover();
}

export function createLayers({ closeDialog, phone }) {
  const open = new Map();
  let invoker;
  document.addEventListener("click", (event) => {
    const button = event.target.closest?.("[popovertarget]");
    if (button) invoker = button;
  }, true);

  function release(node) {
    const active = open.get(node);
    if (!active) return;
    active.stopLayer();
    active.stopPosition?.();
    open.delete(node);
  }

  function track(node) {
    if (open.has(node) || node.matches("[data-slot=menu-content]")) return;
    const dialog = node instanceof HTMLDialogElement;
    const anchor = dialog ? null : invoker?.getAttribute("popovertarget") === node.id ? invoker : node.dataset.anchor ? $(node.dataset.anchor) : null;
    const focused = document.activeElement;
    const stopLayer = bindLayer(node, {
      modal: dialog ? node.matches(":modal") : phone(),
      contains: (target) => anchor?.contains(target) || false,
      onDismiss(reason, event) {
        if (node.dataset.dirty) { event.preventDefault(); return; }
        event.preventDefault();
        if (dialog && reason === "escape-key" && !node.dataset.closeHref) {
          release(node);
          node.close();
        } else if (dialog) closeDialog(node);
        else node.hidePopover();
      },
    });
    const stopPosition = !dialog && !phone() && anchor ? position(anchor, node, { side: "bottom", align: "start", sideOffset: 6, collisionPadding: 8 }) : null;
    open.set(node, { stopLayer, stopPosition, focused });
    mount(node, (signal) => signal.addEventListener("abort", () => release(node), { once: true }), "layer");
  }

  document.addEventListener("beforetoggle", (event) => {
    const node = event.target;
    if (!node.matches?.(".pop[popover]") || node.matches("[data-slot=menu-content]")) return;
    if (event.newState === "open") {
      node.classList.toggle("as-sheet", phone());
      if (phone()) {
        for (const property of ["position", "inset", "margin", "position-anchor", "position-try-fallbacks", "position-visibility"]) node.style.removeProperty(property);
      }
    }
  }, true);

  document.addEventListener("toggle", (event) => {
    const node = event.target;
    if (!node.matches?.("dialog, .pop[popover]")) return;
    if (event.newState === "closed") {
      const focused = open.get(node)?.focused;
      const restore = node.contains(document.activeElement) || document.activeElement === document.body;
      release(node);
      if (restore && focused?.isConnected && !focused.closest("[inert]")) focused.focus({ preventScroll: true });
    } else track(node);
  }, true);

  return { track, release };
}
