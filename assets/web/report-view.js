import { createChange, definePrimitive } from "@ui-sdk/core";
import { createParts } from "@ui-sdk/web";
import { createAgent, registerTools } from "@ui-sdk/web/agent";
import { $ } from "./dom.js";

const periods = ["24h", "7d", "30d", "90d"];
const reports = ["overview", "pages", "acquisition", "audience", "events", "funnels", "revenue", "retention", "performance", "errors"];
const devices = ["desktop", "mobile", "tablet", "unknown"];
const viewReports = new Set([...reports, "dashboards", "reports", "search", "sessions", "heatmaps", "people", "live", "health"]);
const isDate = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

function summary(view) {
  const url = new URL(view, location.origin);
  const params = url.searchParams;
  const filters = params.getAll("f");
  const report = url.pathname.split("/")[2] || "overview";
  const period = [...periods, "custom"].includes(params.get("range")) ? params.get("range") : "7d";
  return {
    report: viewReports.has(report) ? report : "unknown",
    period,
    comparison: params.get("cmp") !== "0",
    from: period === "custom" && isDate(params.get("from")) ? params.get("from") : "",
    to: period === "custom" && isDate(params.get("to")) ? params.get("to") : "",
    match: params.get("fm") === "any" ? "any" : "all",
    filterCount: filters.length,
    country: filters.find((filter) => /^country:[A-Z]{2}$/.test(filter))?.slice(8) || "",
    device: filters.find((filter) => /^device:(desktop|mobile|tablet|unknown)$/.test(filter))?.slice(7) || "",
  };
}

const reportView = definePrimitive({
  name: "report-view",
  options: { view: "string", onValueChange: "callback", apply: "value" },
  state: (options) => ({ value: summary(options.view) }),
  sync: (options) => ({ value: summary(options.view) }),
  api: (context) => {
    const change = createChange(context);
    const update = (patch) => {
      const before = context.store.get().value;
      const next = { ...before, ...patch };
      if (!change("value", next, { reason: "view-change" }) && JSON.stringify(before) !== JSON.stringify(next)) return false;
      return context.options().apply(patch).catch((error) => {
        context.store.set({ value: before });
        throw error;
      });
    };
    const oneOf = (value, choices) => {
      if (!choices.includes(value)) throw new Error(`Choose one of: ${choices.join(", ")}`);
      return value;
    };
    return {
      setPeriod: (period) => update({ period: oneOf(period, periods), from: "", to: "" }),
      setComparison(enabled) {
        if (typeof enabled !== "boolean") throw new Error("Comparison must be true or false.");
        return update({ comparison: enabled });
      },
      setDates(from, to) {
        if (!isDate(from) || !isDate(to) || to < from || (Date.parse(to) - Date.parse(from)) / 86400000 > 365) throw new Error("Choose valid ISO dates, in order, spanning at most 366 days.");
        return update({ period: "custom", from, to });
      },
      setCountry(country) {
        if (typeof country !== "string" || (country !== "" && !/^[A-Z]{2}$/.test(country))) throw new Error("Use a two-letter country code, or an empty string to clear it.");
        return update({ country });
      },
      setDevice: (device) => update({ device: device === "" ? "" : oneOf(device, devices) }),
      openReport: (report) => update({ report: oneOf(report, reports) }),
    };
  },
  slots: (slot) => ({ root: slot({}) }),
  agent: { actions: ["setPeriod", "setComparison", "setDates", "setCountry", "setDevice", "openReport"] },
});

createParts(reportView, { root: { tag: "an-report-view", display: "block" } });

const allowed = new Set(["setPeriod", "setComparison", "setDates", "setCountry", "setDevice", "openReport"]);
const allow = (step) => !step.confirm && step.component === "report-view" && allowed.has(step.action);
const agent = createAgent({ allow });
registerTools(agent, { allow });

export function setupReportView(navigate) {
  const root = $("an-report-view");
  if (!root) return;
  root.setAttribute("view", location.pathname + location.search);
  root.apply = async (patch) => {
    const url = new URL(root.getAttribute("view"), location.origin);
    const site = url.pathname.split("/")[1];
    const switching = "report" in patch && patch.report !== summary(root.getAttribute("view")).report;
    if (switching) url.pathname = `/${site}${patch.report === "overview" ? "" : `/${patch.report}`}`;
    const params = url.searchParams;
    if ("period" in patch) {
      params.set("range", patch.period);
      for (const name of ["from", "to"]) {
        if (patch.period === "custom") params.set(name, patch[name]); else params.delete(name);
      }
    }
    if ("comparison" in patch) {
      if (patch.comparison) params.delete("cmp"); else params.set("cmp", "0");
    }
    for (const dimension of ["country", "device"]) if (dimension in patch) {
      const kept = params.getAll("f").filter((filter) => !filter.startsWith(`${dimension}:`) && !filter.startsWith(`${dimension}!:`));
      params.delete("f");
      for (const filter of kept) params.append("f", filter);
      if (patch[dimension]) params.append("f", `${dimension}:${patch[dimension]}`);
    }
    for (const key of switching ? ["tab", "q", "page", "dialog", "ask"] : ["dialog", "ask"]) params.delete(key);
    await navigate(url.href);
    const current = $("an-report-view");
    if (!current && switching && location.pathname === url.pathname && $("main[data-site]")?.dataset.site === site) return;
    if (!current) throw new Error("Report controls are unavailable. Check the page before trying again.");
    const actual = summary(current.getAttribute("view"));
    const expected = summary(url.href);
    if (Object.keys(patch).some((key) => actual[key] !== expected[key])) throw new Error("The requested view was not applied. Check the current report and dates.");
  };
}
