import "@ui-sdk/web/autocomplete";
import { $, $$, debounce, getJson, here, mount, number, message } from "./dom.js";

export function encodeConditions(form) {
  $$("[data-condition]", form).forEach((row) => {
    $$("[data-dim], [data-op], [data-value]", row).forEach((field) => field.removeAttribute("name"));
    const value = $("[data-value]", row).value.trim();
    const hidden = $("[data-encoded]", row);
    hidden.disabled = !value;
    hidden.value = value ? `${$("[data-dim]", row).value}${$("[data-op]", row).value}:${value}` : "";
  });
}

export function setupFilter(pop) {
  if (pop.dataset.ready) return;
  pop.dataset.ready = "1";
  mount(pop, (signal) => {
    const form = $("form", pop);
    const conditions = $("[data-conditions]", pop);
    const template = $("[data-condition-template]", pop);
    const out = $("[data-match-out]", form);
    let preview;
    let description;
    const suggestions = new WeakMap();

    async function suggest(row) {
      const input = $("ui-autocomplete", row);
      suggestions.get(input)?.abort();
      const request = new AbortController();
      suggestions.set(input, request);
      input.items = [];
      input.status = "loading";
      const params = new URLSearchParams({ dim: $("[data-dim]", row).value });
      for (const key of ["range", "from", "to"]) {
        const field = form.elements[key];
        if (field?.value) params.set(key, field.value);
      }
      const status = $("ui-autocomplete-status", input);
      message(status, "Loading suggestions…");
      try {
        const values = await getJson(`${form.dataset.match.replace("match.json", "values.json")}?${params}`, { signal: AbortSignal.any([signal, request.signal]) });
        if (!row.isConnected || request.signal.aborted) return;
        input.items = [...new Set(values)];
        input.status = "idle";
        message(status, "");
      } catch (error) {
        if (error.name === "AbortError") return;
        input.status = "error";
        message(status, "Couldn’t load suggestions. You can still enter a value.");
      }
    }

    const matchSoon = debounce(async () => {
      preview?.abort();
      preview = new AbortController();
      const request = preview;
      encodeConditions(form);
      const params = new URLSearchParams();
      for (const [key, value] of new FormData(form)) if (value) params.append(key, value);
      out.setAttribute("aria-busy", "true");
      try {
        const result = await getJson(`${form.dataset.match}?${params}`, { signal: AbortSignal.any([signal, request.signal]) });
        if (request.signal.aborted) return;
        const share = result.total ? (result.visitors / result.total) * 100 : 0;
        const count = document.createElement("strong");
        count.className = "num";
        count.textContent = `${number(result.visitors)} visitors match`;
        const hint = document.createElement("span");
        hint.className = "hint";
        hint.textContent = `${share.toFixed(0)}% of all visitors in this period`;
        out.replaceChildren(count, hint);
        out.hidden = false;
      } catch (error) {
        if (error.name !== "AbortError") message(out, "Couldn’t preview this filter. Change a condition to try again.");
      } finally {
        if (!request.signal.aborted) out.removeAttribute("aria-busy");
      }
    }, 250);

    function changed() {
      preview?.abort();
      matchSoon();
    }

    function nameRows() {
      $$("[data-condition]", conditions).forEach((row, index) => {
        $("[data-value]", row).setAttribute("aria-label", `Filter value ${index + 1}`);
        $("ui-autocomplete", row).setAttribute("aria-label", `Filter value ${index + 1}`);
        $("[data-remove-condition]", row).setAttribute("aria-label", `Remove condition ${index + 1}`);
      });
    }

    pop.addEventListener("click", (event) => {
      if (event.target.closest("[data-add-condition]")) {
        const row = template.content.firstElementChild.cloneNode(true);
        conditions.append(row);
        nameRows();
        $("[data-value]", row).focus();
      }
      const remove = event.target.closest("[data-remove-condition]");
      if (!remove) return;
      const row = remove.closest("[data-condition]");
      suggestions.get($("ui-autocomplete", row))?.abort();
      const rows = $$("[data-condition]", conditions);
      if (rows.length > 1) {
        const index = rows.indexOf(row);
        const next = rows[index + 1] || rows[index - 1];
        row.remove();
        $("[data-value]", next).focus();
      } else {
        $("ui-autocomplete", row).value = "";
        $("[data-value]", row).value = "";
      }
      nameRows();
      changed();
    }, { signal });
    form.addEventListener("change", (event) => {
      if (event.target.matches("[data-dim]")) suggest(event.target.closest("[data-condition]"));
      changed();
    }, { signal });
    form.addEventListener("input", changed, { signal });
    form.addEventListener("valuechange", (event) => {
      if (!event.target.matches("ui-autocomplete")) return;
      $("[data-value]", event.target).value = event.detail.value;
      changed();
    }, { capture: true, signal });
    form.addEventListener("focusin", (event) => {
      if (event.target.matches("[data-value]")) suggest(event.target.closest("[data-condition]"));
    }, { signal });

    const describe = $("[data-describe]", pop);
    const question = $("[data-describe-q]", describe);
    const answer = $("[data-describe-out]", describe);
    async function described() {
      if (!question.value.trim()) return;
      description?.abort();
      description = new AbortController();
      const request = description;
      message(answer, "Reading that…");
      try {
        const result = await getJson(describe.dataset.describe, {
          method: "POST", body: new URLSearchParams({ q: question.value, view: here() }),
          headers: { "x-requested-with": "fetch" }, signal: AbortSignal.any([signal, request.signal]),
        });
        if (request.signal.aborted) return;
        if (result.error) return message(answer, result.error);
        const chips = document.createElement("div");
        chips.className = "row";
        for (const text of result.chips) {
          const chip = document.createElement("span");
          chip.className = "chip chip-plain";
          chip.textContent = text;
          chips.append(chip);
        }
        const apply = document.createElement("a");
        apply.className = "btn btn-primary";
        apply.textContent = "Apply";
        apply.href = result.href;
        answer.replaceChildren(chips, apply);
      } catch (error) {
        if (error.name !== "AbortError") message(answer, "Couldn’t reach Analytico. Try again.");
      }
    }
    $("[data-describe-go]", describe).addEventListener("click", described, { signal });
    question.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); described(); }
    }, { signal });
    signal.addEventListener("abort", () => matchSoon.cancel(), { once: true });
    nameRows();
    matchSoon();
  });
}
