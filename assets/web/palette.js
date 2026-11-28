import "@ui-sdk/web/command";
import { $, getJson, mount, message } from "./dom.js";

export function createPalette({ navigate, ask }) {
  const states = new WeakMap();

  function setup(palette) {
    mount(palette, (signal) => {
      const command = $("ui-command", palette);
      const status = $("[data-palette-status]", palette);
      const state = { items: [], loaded: false, loading: false, actions: new Map() };
      states.set(palette, state);

      function render(query = command.query || "") {
        const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
        const rows = state.items.filter((item) => terms.every((term) => `${item.t} ${item.h} ${item.g}`.toLowerCase().includes(term)))
          .filter((item) => terms.length || !["Pages", "Sources"].includes(item.g)).slice(0, 40);
        if (query.trim()) rows.unshift({ g: "Ask", t: query.trim(), h: "Ask about this view", ask: true });
        const list = $("ui-command-list", command);
        state.actions.clear();
        const fragment = document.createDocumentFragment();
        let group;
        let groupName;
        for (const row of rows) {
          if (row.g !== groupName) {
            groupName = row.g;
            group = document.createElement("ui-command-group");
            const heading = document.createElement("ui-command-group-label");
            heading.className = "palette-group";
            heading.textContent = row.g;
            group.append(heading);
            fragment.append(group);
          }
          const key = row.ask ? "ask" : `open:${row.u}`;
          if (state.actions.has(key)) continue;
          state.actions.set(key, row);
          const item = document.createElement("ui-command-item");
          item.className = `palette-item${row.ask ? " ask" : ""}`;
          item.setAttribute("value", key);
          const text = document.createElement("span");
          const title = document.createElement("strong");
          title.textContent = row.ask ? `Ask: “${row.t}”` : row.t;
          const hint = document.createElement("small");
          hint.textContent = row.h;
          text.append(title, hint);
          item.append(text);
          group.append(item);
        }
        list.replaceChildren(fragment);
        command.value = rows.length ? (rows[0].ask ? "ask" : `open:${rows[0].u}`) : null;
        if (state.loaded) message(status, rows.length ? "" : "No matching pages or settings.");
      }

      command.addEventListener("querychange", (event) => render(event.detail.value), { signal });
      command.addEventListener("action", (event) => {
        const row = state.actions.get(event.detail.value);
        if (!row) return;
        palette.close();
        if (row.ask) ask(palette.dataset.ask, row.t);
        else navigate(row.u);
      }, { signal });
      state.render = render;
      state.load = () => {
        if (state.loaded || state.loading) return;
        state.loading = true;
        message(status, "Loading pages and settings…");
        getJson(palette.dataset.source, { signal }).then((items) => {
          if (signal.aborted) return;
          state.items = items;
          state.loaded = true;
          render();
        }).catch((error) => {
          if (error.name !== "AbortError") message(status, "Couldn’t load search. Close and reopen to try again.");
        }).finally(() => { state.loading = false; });
      };
    });
  }

  function open(question = "") {
    const palette = $("#palette");
    if (!palette) return;
    setup(palette);
    const command = $("ui-command", palette);
    command.query = question;
    states.get(palette).render(question);
    states.get(palette).load();
    if (!palette.open) palette.showModal();
    $("input", palette).focus();
  }

  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && ["k", "j"].includes(event.key.toLowerCase()) && $("#palette")) {
      event.preventDefault();
      open();
    }
  });

  return open;
}
