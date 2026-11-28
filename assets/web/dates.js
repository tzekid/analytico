import "@ui-sdk/web/calendar";
import { $, mount } from "./dom.js";

const formatter = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", timeZone: "UTC" });
const shortDate = (iso) => formatter.format(new Date(`${iso}T00:00:00Z`));

export function setupRangeForm(form) {
  if (form.dataset.ready) return;
  form.dataset.ready = "1";
  mount(form, (signal) => {
    const { from, to } = form.elements;
    const error = $("[data-range-error]", form);
    const apply = $(".btn-primary", form);
    const calendar = $("ui-calendar", form);
    const first = from.min;
    function check() {
      to.min = from.value && from.value > first ? from.value : first;
      let message = "";
      if (from.value && to.value && to.value < from.value) message = `To is before From. Pick ${shortDate(from.value)} or later.`;
      else if ((from.value && !from.checkValidity()) || (to.value && !to.checkValidity())) message = `Pick dates between ${shortDate(first)} and ${shortDate(from.max)}.`;
      else if (from.value && to.value && (Date.parse(to.value) - Date.parse(from.value)) / 86400000 >= 366) message = "Choose a range of at most 366 days.";
      error.textContent = message;
      error.hidden = !message;
      to.setAttribute("aria-invalid", String(Boolean(message)));
      apply.disabled = Boolean(message) || !from.value || !to.value;
      if (!apply.disabled) {
        const days = Math.round((Date.parse(to.value) - Date.parse(from.value)) / 86400000) + 1;
        apply.textContent = days === 1 ? `Show ${shortDate(from.value)} · hour by hour` : `Show ${shortDate(from.value)} – ${shortDate(to.value)} · ${days} days`;
        calendar.value = [from.value, to.value];
      } else apply.textContent = "Show these dates";
    }
    form.addEventListener("input", check, { signal });
    calendar.addEventListener("valuechange", (event) => {
      const value = event.detail.value;
      if (!Array.isArray(value) || value.length !== 2) return;
      [from.value, to.value] = value;
      check();
    }, { signal });
    check();
  });
}
