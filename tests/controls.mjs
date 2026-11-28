import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { journey } from "./harness.mjs";

await journey("controls", async (t) => {
  const base = `http://localhost:${t.port}`;
  const setup = t.init(base);
  t.cli("site", "add", "controls", "https://controls.example", "--mode", "session");
  t.cli("site", "add", "other", "https://other.example", "--mode", "session");
  const today = Date.now() - Date.now() % 86400000;
  const iso = (days) => new Date(today - days * 86400000).toISOString().slice(0, 10);
  {
    const db = t.db("analytico.db", {});
    const insert = db.prepare(`INSERT INTO page_views(site_id,event_id,page_id,session_id,occurred_at_ms,received_at_ms,received_date,visitor_day_id,tracking_mode,path,referrer_host,viewport_class,language,tracker_version,consent_mode,internal,country,browser,operating_system,device,traffic_class)
      VALUES((SELECT id FROM sites WHERE slug=?),?,?,?,?,?,?,?,'session',?,'www.google.com','desktop','en','1','analytics',0,?,'chrome','linux',?,'human_like')`);
    for (const site of ["controls", "other"]) for (let day = 0; day < 14; day++) {
      const at = today - day * 86400000 + 1000;
      for (const [path, country, device] of [["/pricing", "DE", "mobile"], ["/checkout", "US", "desktop"]]) {
        insert.run(site, randomUUID(), randomUUID(), randomUUID(), at, at, iso(day), randomUUID().replaceAll("-", "").slice(0, 16), path, country, device);
      }
    }
    db.close();
  }
  await t.serve();
  const context = await t.context({ reducedMotion: "reduce" });
  await context.addInitScript(() => {
    window.uiTools = new Map();
    Object.defineProperty(document, "modelContext", { configurable: true, value: {
      registerTool: async (tool) => { window.uiTools.set(tool.name, tool); },
      unregisterTool: (name) => window.uiTools.delete(name),
    } });
  });
  const page = await t.signUp(context, setup);
  await page.waitForURL(`${base}/controls`);
  const ready = () => page.waitForFunction(() => document.querySelector("an-report-view")?.api && window.uiTools.has("act"));
  await ready();

  const capture = async (name) => {
    if (!process.env.UI_ARTIFACT_DIR) return;
    await mkdir(process.env.UI_ARTIFACT_DIR, { recursive: true });
    await page.screenshot({ path: join(process.env.UI_ARTIFACT_DIR, `${name}.png`), fullPage: false });
  };
  const axe = await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  const audit = async (selector) => {
    await page.evaluate(axe);
    const violations = await page.evaluate(async (selector) => {
      const result = await window.axe.run(document.querySelector(selector), { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] } });
      return result.violations.map((violation) => ({ id: violation.id, targets: violation.nodes.map((node) => node.target) }));
    }, selector);
    assert.deepEqual(violations, [], selector);
  };
  const tool = async (name, args = {}) => page.evaluate(async ({ name, args }) => {
    const result = await window.uiTools.get(name).execute(args);
    if (result.content) return JSON.parse(result.content.find((item) => item.type === "text").text);
    return result;
  }, { name, args });

  await page.keyboard.press("Control+k");
  await page.locator("#palette input").fill("Pages");
  await page.locator("#palette .palette-item", { hasText: "Pages" }).last().waitFor();
  await page.keyboard.press("ArrowDown");
  assert.ok(await page.locator("#palette input").getAttribute("aria-activedescendant"));
  await capture("command-palette");
  await audit("#palette");
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/controls\/pages/);
  await page.getByRole("heading", { name: "Pages", exact: true }).waitFor();
  assert.equal(await page.locator(".site-switch").getAttribute("aria-haspopup"), "menu");

  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await capture("actions-open");
  await page.getByRole("menuitem", { name: "Create alert…", exact: true }).waitFor();
  await page.keyboard.press("End");
  await audit("#actions-pop");
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("role")), "menuitem");
  await page.keyboard.press("Escape");
  await t.until(() => page.getByRole("button", { name: "More actions", exact: true }).evaluate((el) => document.activeElement === el), "menu restores focus");

  await page.getByRole("button", { name: "Filter", exact: true }).click();
  const filter = page.locator("#filter-pop");
  await filter.locator("[data-dim]").selectOption("page");
  await filter.locator("[data-value]").fill("/pri");
  await filter.getByRole("option", { name: "/pricing", exact: true }).waitFor();
  await audit("#filter-pop");
  let held = false;
  let release;
  let finish;
  const gate = new Promise((resolve) => { release = resolve; });
  const finished = new Promise((resolve) => { finish = resolve; });
  const oldSuggestions = /\/controls\/values\.json\?dim=country/;
  await page.route(oldSuggestions, async (route) => {
    try {
      const response = await route.fetch();
      held = true;
      await gate;
      await route.fulfill({ response }).catch(() => {});
    } finally { finish(); }
  });
  await filter.locator("[data-dim]").selectOption("country");
  await t.until(() => held, "older suggestions held");
  await filter.locator("[data-dim]").selectOption("page");
  await filter.locator("[data-value]").fill("/pri");
  await filter.getByRole("option", { name: "/pricing", exact: true }).waitFor();
  release();
  await finished;
  await page.unroute(oldSuggestions);
  assert.deepEqual(await filter.locator("ui-autocomplete").evaluate((el) => [...el.items].sort()), ["/checkout", "/pricing"]);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  assert.equal(await filter.locator("[data-value]").inputValue(), "/pricing");
  await filter.getByRole("button", { name: "Add condition" }).click();
  await filter.locator("[data-condition]").last().locator("[data-value]").fill("temporary");
  await filter.getByRole("button", { name: "Remove condition 2", exact: true }).click();
  assert.equal(await filter.locator("[data-condition]").count(), 1);
  assert.equal(await filter.locator("[data-value]").inputValue(), "/pricing");
  assert.equal(await filter.locator("[data-value]").evaluate((el) => document.activeElement === el), true);
  await capture("filter-builder");
  await filter.getByRole("button", { name: "Apply", exact: true }).click();
  await page.locator(".chips .chip", { hasText: "Page is /pricing" }).waitFor();
  await page.getByRole("button", { name: "Choose dates", exact: true }).click();
  const range = page.locator("#range-pop");
  await range.locator("ui-calendar-grid").waitFor();
  const columns = await range.locator("ui-calendar-grid").evaluate((grid) => {
    const centers = (selector) => Array.from(grid.querySelectorAll(selector)).slice(0, 7).map((el) => { const r = el.getBoundingClientRect(); return r.x + r.width / 2; });
    return { headings: centers("[role=columnheader]"), days: centers("[role=gridcell]") };
  });
  assert.equal(columns.headings.length, 7);
  columns.headings.forEach((x, index) => assert.ok(Math.abs(x - columns.days[index]) < 2, "weekday aligned with its dates"));
  await capture("date-range");
  await range.locator(`ui-calendar-day[data-value='${iso(4)}']`).focus();
  await page.keyboard.press("Space");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space");
  assert.equal(await range.locator("input[name=from]").inputValue(), iso(4));
  assert.equal(await range.locator("input[name=to]").inputValue(), iso(1));
  await range.locator("input[name=to]").fill(iso(5));
  assert.equal(await range.locator(".btn-primary").isDisabled(), true);
  await range.locator("input[name=to]").fill(iso(1));
  await range.locator(".btn-primary").click();
  await page.waitForURL((url) => url.searchParams.get("from") === iso(4) && url.searchParams.get("to") === iso(1));
  await page.locator(".chips .chip", { hasText: "Page is /pricing" }).waitFor();
  assert.deepEqual(new URL(page.url()).searchParams.getAll("f"), ["page:/pricing"]);

  await page.goto(`${base}/controls?range=7d&f=page%3A%2Fpricing`);
  await ready();
  const snapshot = await tool("snapshot");
  assert.ok(JSON.stringify(snapshot).includes("Analytics view"));
  assert.doesNotMatch(JSON.stringify(snapshot), /pricing|google|owner@example|Filter value|Search commands/);
  let result = await tool("act", { steps: [{ ref: "Analytics view", action: "setPeriod", args: ["30d"] }] });
  assert.equal(result.ok, true, JSON.stringify(result));
  await page.waitForURL((url) => url.searchParams.get("range") === "30d");
  await t.until(() => page.locator("an-report-view").getAttribute("view").then((view) => view.includes("30d")), "agent period rendered");
  result = await tool("act", { steps: [{ ref: "Analytics view", action: "setCountry", args: ["DE"] }] });
  assert.equal(result.ok, true, JSON.stringify(result));
  await page.locator(".chips .chip", { hasText: "Country is DE" }).waitFor();
  assert.ok(new URL(page.url()).searchParams.getAll("f").includes("page:/pricing"));
  const before = page.url();
  result = await tool("act", { steps: [{ ref: "Analytics view", action: "setPeriod", args: ["../../settings"] }] });
  assert.equal(result.ok, false);
  assert.equal(page.url(), before);
  result = await tool("act", { steps: [{ ref: "Analytics view", action: "press", args: ["Delete"] }] });
  assert.equal(result.ok, false);
  await page.goto(`${base}/controls?range=7d&fm=any&f=country%3ADE&f=country%3AUS&f=device%3Amobile&f=device%3Adesktop`);
  await ready();
  result = await tool("act", { steps: [{ ref: "Analytics view", action: "setPeriod", args: ["30d"] }] });
  assert.equal(result.ok, true, JSON.stringify(result));
  await t.until(() => page.locator("an-report-view").getAttribute("view").then((view) => view.includes("30d")), "multiple filters preserved through period change");
  assert.deepEqual(new URL(page.url()).searchParams.getAll("f"), ["country:DE", "country:US", "device:mobile", "device:desktop"]);
  result = await tool("act", { steps: [{ ref: "Analytics view", action: "setCountry", args: ["DE"] }] });
  assert.equal(result.ok, true, JSON.stringify(result));
  await t.until(() => page.locator(".chips .chip").count().then((count) => count === 3), "only the requested dimension replaced");
  assert.deepEqual(new URL(page.url()).searchParams.getAll("f"), ["device:mobile", "device:desktop", "country:DE"]);
  await page.goto(`${base}/controls`);
  await ready();
  assert.equal((await tool("snapshot")).find((entry) => entry.component === "report-view").value.period, "30d");
  await page.goto(`${base}/controls?range=7d&from=private-query-marker&to=private-query-marker`);
  await ready();
  assert.doesNotMatch(JSON.stringify(await tool("snapshot")), /private-query-marker/);
  await page.goto(`${base}/settings/ai`);
  await page.waitForFunction(() => window.uiTools.has("snapshot"));
  assert.deepEqual(await tool("snapshot"), []);

  await page.goto(`${base}/controls/funnels`);
  const builder = page.locator("[data-funnel-builder]");
  await builder.locator("input[name=name]").fill("Checkout journey");
  let steps = builder.locator("[data-step]");
  await steps.nth(0).locator("input").fill("/pricing");
  await steps.nth(1).locator("select").selectOption("path");
  await steps.nth(1).locator("input").fill("/checkout");
  await steps.nth(0).locator("[data-drag]").focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  assert.equal(await steps.first().locator("input").inputValue(), "/pricing");
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  assert.equal(await steps.first().locator("input").inputValue(), "/checkout");
  assert.equal(await page.evaluate(() => document.activeElement.hasAttribute("data-drag")), true);
  await builder.getByRole("button", { name: "Create funnel", exact: true }).click();
  await page.waitForURL(/\/controls\/funnels\/\d+$/);
  await page.reload();
  assert.equal(await page.locator("[data-step] input").first().inputValue(), "/checkout");
  const firstMatch = page.locator("[data-step] input").first();
  const autosaved = page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/controls/funnels/"));
  await firstMatch.fill("/updated-checkout");
  await firstMatch.press("Tab");
  await autosaved;
  await t.until(() => page.locator("[data-step] input").first().getAttribute("value").then((value) => value === "/updated-checkout"), "autosave reconciled");
  assert.equal(await page.locator("[data-step] [data-remove-step]").first().evaluate((el) => document.activeElement === el), true);
  assert.equal(await firstMatch.inputValue(), "/updated-checkout");

  await page.goto(`${base}/controls/dashboards`);
  await page.getByRole("button", { name: "Create dashboard", exact: true }).click();
  await page.waitForURL(/\/controls\/dashboards\/\d+\?edit=1$/);
  const tiles = page.locator("[data-tiles] .dash-tile");
  const keys = await tiles.evaluateAll((nodes) => nodes.map((node) => node.dataset.key));
  await tiles.first().locator("[data-drag]").focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("End");
  await page.keyboard.press("Space");
  await t.until(() => page.locator("[data-saved]").textContent().then((text) => text === "Saved"), "dashboard order saved");
  await page.reload();
  assert.deepEqual(await tiles.evaluateAll((nodes) => nodes.map((node) => node.dataset.key)), [...keys.slice(1), keys[0]]);
  const pointerOrder = await tiles.evaluateAll((nodes) => nodes.map((node) => node.dataset.key));
  const handle = await tiles.nth(1).locator("[data-drag]").boundingBox();
  const target = await tiles.nth(2).boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width - 8, target.y + 40, { steps: 12 });
  await page.mouse.up();
  await t.until(() => page.locator("[data-saved]").textContent().then((text) => text === "Saved"), "pointer order saved");
  await page.reload();
  [pointerOrder[1], pointerOrder[2]] = [pointerOrder[2], pointerOrder[1]];
  assert.deepEqual(await tiles.evaluateAll((nodes) => nodes.map((node) => node.dataset.key)), pointerOrder);
  await page.route("**/dashboards/*/save", (route) => route.fulfill({ status: 503, contentType: "application/json", body: '{"ok":false}' }));
  await tiles.first().locator("[data-drag]").focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("End");
  await page.keyboard.press("Space");
  await page.locator("[data-saved]", { hasText: "Couldn’t save" }).waitFor();
  await page.unroute("**/dashboards/*/save");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await t.until(() => page.locator("[data-saved]").textContent().then((text) => text === "Saved"), "failed save retried");
  await page.reload();
  assert.deepEqual(await tiles.evaluateAll((nodes) => nodes.map((node) => node.dataset.key)), [...pointerOrder.slice(1), pointerOrder[0]]);
  await capture("dashboard-editor");

  await page.goto(`${base}/controls`);
  await page.getByRole("button", { name: "Choose dates", exact: true }).click();
  await audit("#range-pop");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Choose dates", exact: true }).click();
  await capture("phone-date-range");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const sheet = await range.boundingBox();
  assert.ok(Math.abs(sheet.y + sheet.height - 844) < 2, "mobile dates anchored to the bottom");
  await page.emulateMedia({ colorScheme: "dark" });
  await capture("phone-date-range-dark");
  await audit("#range-pop");

  return "command and menu keyboard paths, filter autocomplete, UTC dates with filters, restricted browser-agent actions, delayed suggestions, persisted pointer and keyboard reordering, save failure and retry, light/dark calendar accessibility and phone layout";
});
