// Full mode end to end: consent (regional policy, banner, GPC, deny,
// withdraw), geography, SPA routes, errors, ecommerce, site search, outbound
// links, identity across devices and domains, heatmaps with the live overlay,
// form analytics, session replay with masking, deletion — then the workspace
// screens, roles, public links, the read API, the audit log and the
// integrations against stand-in Google, Meta, Slack and webhook endpoints.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { journey, signer } from "./harness.mjs";

const snippets = {};
const google = signer();

// Fixture pages. Each proxy plays Caddy for one origin and one visitor
// address: A is a German address, B a US one.
function pages(origin, other) {
  const page = (body, extra = "") => `<!doctype html><html><head><title>Fixture</title>${snippets[origin] || ""}${extra}</head><body>${body}</body></html>`;
  return {
    "/home": page(`<style>.private{background-image:url('/pixel?token=stylesheet-secret')}</style><h1 data-analytics-section="hero">Secret heading</h1><p>Visible text for the replay.</p>
      <input type="hidden" name="csrf" value="hidden-csrf-secret"><input id="private-choice" type="checkbox" checked><a href="/reset?token=url-token-secret#private">Reset</a><div id="person-email-example-test" class="private" style="background:url('/pixel?token=inline-style-secret')" data-private="attribute-secret" title="title-secret"></div>
      <a id="to-pricing" href="/pricing">Pricing</a> <a id="to-other" href="${other}/welcome">Our other shop</a>
      <a class="ext" href="https://partner.example/offer">Partner</a> <a href="/files/menu.pdf" class="ext">Menu</a>
      <script>document.addEventListener("click", (e) => { if (e.target.closest("a.ext")) e.preventDefault(); });</script>`),
    "/pricing": page(`<h1>Plans</h1><div id="person-alice-example-test"><button id="basic" style="width:200px;height:60px">Basic</button><button data-analytics-action="buy" style="width:200px;height:60px">Buy</button></div>
      <form name="signup" data-analytics-form="signup" onsubmit="return false"><input name="email" id="email" data-analytics-field="email" type="email" required><input name="private-person-identifier" id="alice-smith-private" data-analytics-field="company"><button>Sign up</button></form>
      <div style="height:2400px"></div>`),
    "/catalog": page(`<h1>Search</h1><div data-analytics-search-results="0">No results</div>`),
    "/spa": page(`<h1>App</h1><button id="next" onclick="history.pushState({}, '', '/spa/step-2')">Next</button>`),
    "/broken": page(`<h1>Broken</h1><script>setTimeout(() => { undefinedFunction(); }, 50);</script>`),
    "/welcome": page(`<h1>Welcome from the other shop</h1>`),
    "/checkout": page(`<h1>Checkout</h1>`),
  };
}

// Stand-ins for Google (OpenID, Search Console, GA4, Ads), Meta, Slack and a
// webhook receiver. They record what Analytico sends.
const received = { slack: [], hook: [], ads: [], meta: [], tokenGrants: [], adsRefused: 0 };
const codes = new Map();
function fake({ incoming, outgoing, url, base, body, json }) {
  if (url.pathname === "/.well-known/openid-configuration") return json({ issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, jwks_uri: `${base}/jwks` });
  if (url.pathname === "/jwks") return json(google.jwks);
  if (url.pathname === "/authorize") {
    const code = randomBytes(8).toString("hex");
    codes.set(code, { nonce: url.searchParams.get("nonce"), scope: url.searchParams.get("scope") });
    outgoing.writeHead(302, { location: `${url.searchParams.get("redirect_uri")}?code=${code}&state=${url.searchParams.get("state")}` });
    return outgoing.end();
  }
  if (url.pathname === "/token") {
    const form = new URLSearchParams(body);
    received.tokenGrants.push(form.get("grant_type"));
    if (form.get("grant_type") === "refresh_token") return json({ access_token: "access-2", token_type: "Bearer" });
    const grant = codes.get(form.get("code")) || {};
    if (form.get("redirect_uri").endsWith("/integrations/google/callback")) return json({ access_token: "access-1", refresh_token: "refresh-1", token_type: "Bearer" });
    const claims = { iss: base, aud: "test-client", sub: "google-owner", exp: Math.floor(Date.now() / 1000) + 300, nonce: grant.nonce, email: "owner@example.test", email_verified: true };
    return json({ id_token: google.sign(claims), token_type: "Bearer" });
  }
  if (url.pathname.includes("/searchAnalytics/query")) {
    assert.equal(incoming.headers.authorization, "Bearer access-2");
    const day = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
    return json({ rows: [
      { keys: [day, "urban garden ideas", "https://shop.example/pricing"], clicks: 82, impressions: 2100, position: 4.2 },
      { keys: [day, "how to start seeds indoors", "https://shop.example/"], clicks: 38, impressions: 1800, position: 8.7 },
      // A malformed answer is stored as zeros, never trusted as a number.
      { keys: [day, "malformed numbers", "https://shop.example/"], clicks: "NaN", impressions: "1e30", position: "inf" },
    ] });
  }
  if (url.pathname.endsWith(":runReport")) {
    const request = JSON.parse(body);
    const start = new Date(request.dateRanges[0].startDate);
    const second = request.dimensions[1]?.name;
    const rows = [];
    // One day of history per month: 120 views, 40 users.
    const day = start.toISOString().slice(0, 10).replaceAll("-", "");
    const value = { pagePath: "/old-post", sessionSource: "google", countryId: "fr", deviceCategory: "mobile" }[second];
    rows.push({ dimensionValues: [{ value: day }, ...(second ? [{ value }] : [])], metricValues: [{ value: "120" }, { value: "40" }] });
    rows.push({ dimensionValues: [], metricValues: [{ value: "1" }, { value: "1" }] });
    return json({ rows });
  }
  if (url.pathname.endsWith("googleAds:searchStream")) {
    assert.equal(incoming.headers["developer-token"], "dev-token");
    const day = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    return json([{ results: [{ segments: { date: day }, campaign: { name: "spring" }, metrics: { costMicros: "12500000" }, customer: { currencyCode: "EUR" } }] }]);
  }
  if (url.pathname.endsWith(":uploadClickConversions")) {
    // The first upload is refused (a quota, an expired token): it goes again.
    if (received.adsRefused++ === 0) return json({ error: { status: "RESOURCE_EXHAUSTED" } }, 429);
    received.ads.push(JSON.parse(body));
    return json({ results: [] });
  }
  if (url.pathname.endsWith("/insights")) {
    const day = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    return json({ data: [{ date_start: day, campaign_name: "reels", spend: "40.50", account_currency: "EUR" }] });
  }
  if (url.pathname.endsWith("/events") && url.searchParams.get("access_token")) {
    received.meta.push(JSON.parse(body));
    return json({ events_received: 1 });
  }
  if (url.pathname === "/slack") { received.slack.push(JSON.parse(body)); return json({ ok: true }); }
  if (url.pathname === "/hook") { received.hook.push({ body, signature: incoming.headers["x-analytico-signature"], timestamp: incoming.headers["x-analytico-timestamp"] }); return json({ ok: true }); }
}

await journey("v3", async (t) => {
  // Each proxy plays Caddy for one origin and one visitor address: A is a
  // German address, B a US one.
  const other = {};
  const fixture = (path, origin) => pages(origin, other[origin])[path];
  const originA = `http://localhost:${await t.proxy("198.51.100.42", fixture)}`;
  const originB = `http://127.0.0.1:${await t.proxy("203.0.113.9", fixture)}`;
  other[originA] = originB;
  other[originB] = originA;
  const fakeBase = await t.standIn(fake);

  // A two-range location database: the German address and the US one.
  const csv = [
    "0.0.0.0,198.51.99.255,ZZ,ZZ,,,0,0",
    '198.51.100.0,198.51.100.255,EU,DE,Berlin,"Berlin",52.5,13.4',
    "198.51.101.0,203.0.112.255,ZZ,ZZ,,,0,0",
    "203.0.113.0,203.0.113.255,NA,US,California,San Francisco,37.7,-122.4",
    "203.0.114.0,255.255.255.255,ZZ,ZZ,,,0,0",
    "::,ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff,ZZ,ZZ,,,0,0",
  ].join("\n") + "\n";
  const csvPath = join(t.temporary, "dbip-city-lite.csv.gz");
  await writeFile(csvPath, gzipSync(csv));

  const setupLink = t.init(originA);
  assert.match(t.cli("geo", "import", csvPath), /geo imported ipv4_ranges=\d+/);
  // Full is the default mode; the regional policy asks EU visitors.
  const added = t.cli("site", "add", "shop", originA, "--mode", "full");
  assert.match(added, /mode=full/);
  const publicId = /public_id=([^ ]+)/.exec(added)[1];
  t.cli("site", "origin-add", "shop", originB);
  t.cli("site", "add", "blog", "https://blog.example", "--mode", "lite");
  t.cli("goal", "add", "shop", "purchased", "event", "purchase");
  for (const origin of [originA, originB]) {
    snippets[origin] = t.cli("site", "snippet", "shop", origin).trim();
  }

  await t.serve();
  // The startup line can reach the log just after readiness answers.
  await t.until(() => /geo=on/.test(t.log), "startup line with geo=on");
  const db = t.db();
  const replays = t.db("replays.db");
  const row = (sql, ...args) => db.prepare(sql).get(...args);
  const rows = (sql, ...args) => db.prepare(sql).all(...args);

  // Turn on the banner and recording through the server's own settings path
  // later; the banner is on by default for new websites created in the UI,
  // but CLI-added sites start without it. Recording 100% with triggers.
  t.expectedErrors = /undefinedFunction/;
  const newContext = t.context;

  // ---------------------------------------------------------------- the owner

  const owner = await newContext();
  const page = await t.signUp(owner, setupLink);
  await page.waitForURL(`${originA}/shop`);

  // Consent & privacy: regional policy (default) with the banner on.
  await page.goto(`${originA}/settings/consent?site=shop`);
  await page.getByLabel("Show the Analytico banner (small, accessible, two equal buttons)").check();
  await page.getByRole("button", { name: "Save" }).click();
  await page.locator(".toast", { hasText: "Consent settings saved" }).waitFor();
  // Recording: every consented session, all text masked.
  await page.goto(`${originA}/settings/recording?site=shop`);
  await page.locator("input[name=replay_percent]").fill("100");
  await page.locator("input[name=replay_triggers]").check();
  await page.locator("textarea[name=record_exclude]").fill("/checkout");
  await page.getByRole("button", { name: "Save" }).click();
  await page.locator(".toast", { hasText: "Recording settings saved" }).waitFor();

  // An unauthenticated cross-domain claim stays Lite and never reaches storage.
  const plantedVisitor = randomUUID();
  const plantedSession = randomUUID();
  const planted = `${publicId}~${plantedVisitor}~${plantedSession}~granted.invalid`;
  const claimContext = await newContext();
  const claimPage = await claimContext.newPage();
  const [claimResponse] = await Promise.all([claimPage.waitForResponse((response) => response.url().endsWith("/e") && response.status() === 200), claimPage.goto(`${originA}/home?_an=${encodeURIComponent(planted)}`)]);
  assert.equal((await claimResponse.json()).continued, undefined);
  assert.equal(await claimPage.evaluate(() => Object.keys(localStorage).length), 0);
  assert.equal(row("SELECT count(*) n FROM page_views WHERE visitor_id=?", plantedVisitor).n, 0);
  await claimContext.close();

  // ---------------------------------------------------------------- an EU visitor

  const visitorEU = await newContext();
  const eu = await visitorEU.newPage();
  const decision = (target) => target.waitForResponse((response) => response.url().endsWith("/e") && response.status() === 200);
  const pageViewDecision = (target) => target.waitForResponse((response) => new URL(response.url()).pathname === "/e" && response.status() === 200 && response.request().postData()?.includes('"type":"page_view"'));
  let [response] = await Promise.all([decision(eu), eu.goto(`${originA}/home?utm_source=newsletter&utm_campaign=welcome`)]);
  assert.equal((await response.json()).upgrade, "ask");
  // Nothing is stored before consent; the page view still counts as Lite.
  assert.equal(await eu.evaluate(() => Object.keys(localStorage).length), 0);
  const banner = eu.locator("div >> internal:control=enter-frame").first();
  void banner;
  await eu.getByRole("dialog", { name: "Analytics consent" }).getByRole("button", { name: "Allow" }).click();
  await t.until(() => row("SELECT count(*) n FROM page_views WHERE site_id=1 AND visitor_id IS NOT NULL AND consent_mode='granted'").n === 1, "consent attaches the page view");
  const visitorA = await eu.evaluate((site) => localStorage.getItem(`analytico:${site}:visitor`).split(".")[0], publicId);
  const pv = row("SELECT country,region,city,consent_mode FROM page_views WHERE visitor_id=?", visitorA);
  assert.deepEqual({ ...pv }, { country: "DE", region: "Berlin", city: "Berlin", consent_mode: "granted" });
  await eu.evaluate(async () => {
    if (!window.CSSStyleSheet || !("adoptedStyleSheets" in document)) return;
    const sheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    sheet.replaceSync(`.private{background:url('/pixel?token=replace-sync-secret')}`);
    await sheet.replace(`.private{background:url('/pixel?token=replace-secret')}`);
    sheet.cssRules[0].style.setProperty("--css-property-private", "css-property-value-secret");
    sheet.cssRules[0].style.removeProperty("--css-property-private");
  });
  await eu.locator("#private-choice").uncheck();

  // A second page in the same session carries the identity from the start.
  await Promise.all([decision(eu), eu.locator("#to-pricing").click()]);
  const pricing = await t.until(() => row("SELECT visitor_id,session_id FROM page_views WHERE path='/pricing' AND visitor_id=?", visitorA), "identified second page");
  assert.ok(pricing.session_id);
  // Heatmap clicks, a rage click and form fields (never values).
  await eu.locator("#basic").click({ position: { x: 20, y: 20 } });
  for (let index = 0; index < 3; index++) await eu.locator("[data-analytics-action=buy]").click();
  await eu.locator("#email").fill("secret-typed@example.test");
  await eu.locator("#alice-smith-private").fill("Typed Company Ltd");
  await eu.locator("#alice-smith-private").blur();
  await eu.mouse.wheel(0, 1600);
  await delay(1200);
  // Leaving sends the summary with clicks, attention and form fields.
  await Promise.all([decision(eu), eu.goto(`${originA}/catalog?q=Garden+Tools`)]);
  await t.until(() => row("SELECT count(*) n FROM click_cells WHERE path='/pricing'").n >= 2, "click cells");
  assert.ok(row("SELECT sum(rage) n FROM click_cells WHERE path='/pricing'").n >= 1);
  assert.equal(row("SELECT count(*) n FROM click_cells WHERE element LIKE '%alice%'").n, 0);
  const form = rows("SELECT field,abandons,submits FROM form_fields WHERE form='signup' ORDER BY field");
  assert.deepEqual(form.map((entry) => entry.field), ["", "company", "email"]);
  assert.equal(form.find((entry) => entry.field === "company").abandons, 1);
  assert.ok(row("SELECT attention_json a FROM page_summaries WHERE visitor_id=? AND attention_json IS NOT NULL", visitorA));
  assert.equal(row("SELECT search_term t,search_results r FROM page_views WHERE path='/catalog'").t, "garden tools");
  assert.equal(row("SELECT search_results r FROM page_views WHERE path='/catalog'").r, 0);
  // An email address in the search box is never stored.
  await Promise.all([decision(eu), eu.goto(`${originA}/catalog?q=someone%40example.test`)]);
  assert.equal(row("SELECT count(*) n FROM page_views WHERE search_term LIKE '%@%'").n, 0);

  // Outbound links and downloads keep the host or file name only.
  await Promise.all([decision(eu), eu.goto(`${originA}/home`)]);
  await eu.locator("a.ext", { hasText: "Partner" }).click();
  await eu.locator("a.ext", { hasText: "Menu" }).click();
  // The token never stays in a link: a right click ("Copy link") leaves it
  // out, and a click carries it only while that click is followed.
  const toOther = eu.locator("#to-other");
  await toOther.click({ button: "right" });
  assert.equal(await toOther.getAttribute("href"), `${originB}/welcome`);
  await toOther.evaluate((link) => link.addEventListener("click", (event) => { window.followed = link.href; event.preventDefault(); }, { once: true }));
  await toOther.click();
  assert.match(await eu.evaluate(() => window.followed), /[?&]_an=/);
  await t.until(async () => await toOther.getAttribute("href") === `${originB}/welcome`, "token removed after the click");
  // Cross-domain: the link to the other domain carries the visit along.
  await Promise.all([decision(eu), toOther.click()]);
  await eu.waitForURL(`${originB}/welcome`);
  assert.equal(new URL(eu.url()).searchParams.get("_an"), null);
  await t.until(() => row("SELECT visitor_id v FROM page_views WHERE path='/welcome'")?.v === visitorA, "same visitor on the other domain");
  assert.equal(row("SELECT country c FROM page_views WHERE path='/welcome'").c, "US");
  await t.until(() => row("SELECT count(*) n FROM events WHERE name='outbound_click' AND json_extract(properties_json,'$.host')='partner.example'").n === 1, "outbound host");
  assert.equal(row("SELECT json_extract(properties_json,'$.file') f FROM events WHERE name='file_download'").f, "menu.pdf");

  // The session was recorded (100%), masked in the browser.
  await t.until(() => replays.prepare("SELECT count(*) n FROM replay_chunks WHERE session_id=?").get(pricing.session_id).n > 0, "replay chunks");
  const recorded = replays.prepare("SELECT data FROM replay_chunks WHERE session_id=?").all(pricing.session_id).map((chunk) => (chunk.data[0] === 0x1f && chunk.data[1] === 0x8b ? gunzipSync(chunk.data) : Buffer.from(chunk.data)).toString()).join("");
  assert.ok(recorded.includes('"type":2'), "a full snapshot was recorded");
  for (const secret of ["Secret heading", "secret-typed@example.test", "Typed Company Ltd", "Visible text for the replay", "hidden-csrf-secret", "url-token-secret", "attribute-secret", "title-secret", "stylesheet-secret", "inline-style-secret", "replace-sync-secret", "replace-secret", "css-property-private", "css-property-value-secret", "person-email-example-test", "alice-smith-private", "private-person-identifier", "isChecked", "utm_source=newsletter"]) assert.ok(!recorded.includes(secret), `${secret} must be masked`);

  // ---------------------------------------------------------------- SPA routes and errors

  await Promise.all([decision(eu), eu.goto(`${originA}/spa`)]);
  await Promise.all([decision(eu), eu.locator("#next").click()]);
  await t.until(() => row("SELECT navigation_type t FROM page_views WHERE path='/spa/step-2'")?.t === "spa", "SPA route counted");
  await t.until(() => row("SELECT count(*) n FROM page_summaries ps JOIN page_views pv ON pv.page_id=ps.page_id WHERE pv.path='/spa'").n === 1, "summary of the previous route");
  await Promise.all([decision(eu), eu.goto(`${originA}/broken`)]);
  await t.until(() => row("SELECT count(*) n FROM errors WHERE path='/broken' AND visitor_id=?", visitorA).n === 1, "error recorded");
  assert.equal(row("SELECT message m FROM errors").m, "ReferenceError");

  // ---------------------------------------------------------------- ecommerce and identity

  await Promise.all([decision(eu), eu.goto(`${originA}/checkout?gclid=Cj0KEQ-test`)]);
  await eu.evaluate(() => {
    analytico.identify("user-42");
    analytico.track("purchase", {}, { value_minor: 4900, currency: "EUR", order_id: "A-1001", items: [{ id: "seed-kit", name: "Seed starter kit", price_minor: 3900, quantity: 1 }, { id: "guide", name: "Garden guide", price_minor: 1000, quantity: 1 }] });
  });
  await Promise.all([decision(eu), eu.goto(`${originA}/home`)]);
  await t.until(() => row("SELECT count(*) n FROM events WHERE name='purchase'").n === 1, "browser order");
  assert.equal(row("SELECT click_id c FROM page_views WHERE path='/checkout'").c, "gclid:Cj0KEQ-test");
  // The shop's server confirms the same order: counted once, server wins.
  const now = Date.now();
  const server = JSON.stringify({ v: 2, site: publicId, sent_at_ms: now, records: [{ event_id: "9a4f8f8e-1c2b-4d3e-8f00-000000000001", type: "event", occurred_at_ms: now, tracking_mode: "full", consent_mode: "server", tracker_version: "backend", release_id: "", internal: false, name: "purchase", value_minor: 4500, currency: "EUR", order_id: "A-1001", user_id: "user-42", items: [{ id: "seed-kit", name: "Seed starter kit", price_minor: 3500, quantity: 1 }, { id: "guide", name: "Garden guide", price_minor: 1000, quantity: 1 }], properties: {} }] });
  assert.equal((await fetch(`http://127.0.0.1:${t.port}/i`, { method: "POST", headers: { "content-type": "application/json", ...t.sign("shop", server) }, body: server })).status, 204);
  assert.equal(row("SELECT count(*) n FROM visitor_links WHERE visitor_id=?", visitorA).n, 1);

  // Another device of the same person.
  const phone = await newContext({ viewport: { width: 390, height: 844 }, isMobile: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" });
  const mobile = await phone.newPage();
  await Promise.all([decision(mobile), mobile.goto(`${originA}/home`)]);
  await mobile.getByRole("dialog", { name: "Analytics consent" }).getByRole("button", { name: "Allow" }).click();
  await t.until(() => mobile.evaluate((site) => !!localStorage.getItem(`analytico:${site}:visitor`), publicId), "phone consented");
  await mobile.evaluate(() => analytico.identify("user-42"));
  const userHash = await t.until(() => row("SELECT user_hash u FROM visitors WHERE visitor_id=?", visitorA)?.u, "linked user");
  await t.until(() => row("SELECT count(*) n FROM visitor_links WHERE user_hash=?", userHash).n === 2, "two devices, one person");

  // ---------------------------------------------------------------- a US visitor, GPC, decline, withdraw

  const visitorUS = await newContext();
  const us = await visitorUS.newPage();
  const automaticReplay = us.waitForRequest((request) => new URL(request.url()).pathname === "/r");
  [response] = await Promise.all([decision(us), us.goto(`${originB}/welcome`)]);
  assert.equal((await response.json()).upgrade, "grant");
  // Outside the EU nobody is asked: identity follows right away, without a banner.
  await t.until(() => us.evaluate((site) => localStorage.getItem(`analytico:${site}:consent`) === "auto", publicId), "not required outside the EU");
  assert.equal(await us.getByRole("dialog", { name: "Analytics consent" }).count(), 0);

  // A stricter current policy also applies to automatically consented replay.
  const automaticUrl = new URL((await automaticReplay).url());
  automaticUrl.searchParams.set("seq", "99999");
  for (const policy of ["everyone", "regional"]) {
    const changedPolicy = await page.context().request.post(`${originA}/settings/consent/update`, { headers: { origin: originA }, form: { site: "shop", policy, banner: "1" }, maxRedirects: 0 });
    assert.equal(changedPolicy.status(), 303);
    if (policy === "everyone") {
      const refusedReplay = await visitorUS.request.post(automaticUrl.href, { headers: { origin: originB, "content-type": "text/plain" }, data: "[]" });
      assert.equal(refusedReplay.status(), 403);
    }
  }

  const gpcContext = await newContext({ extraHTTPHeaders: { "Sec-GPC": "1" } });
  await gpcContext.addInitScript((site) => {
    Object.defineProperty(Navigator.prototype, "globalPrivacyControl", { get: () => true });
    if (location.protocol === "http:" || location.protocol === "https:") {
      for (const name of ["visitor", "session", "click", "arrival", "replay", "consent"]) localStorage.setItem(`analytico:${site}:${name}`, "fixture");
    }
  }, publicId);
  const gpc = await gpcContext.newPage();
  [response] = await Promise.all([decision(gpc), gpc.goto(`${originB}/welcome`)]);
  assert.equal((await response.json()).upgrade, "never");
  assert.equal(await gpc.evaluate(() => Object.keys(localStorage).length), 0);
  await t.until(() => row("SELECT count(*) n FROM page_views WHERE consent_mode='gpc'").n === 1, "GPC stays Lite");

  const declined = await newContext();
  const no = await declined.newPage();
  await Promise.all([decision(no), no.goto(`${originA}/home`)]);
  await no.getByRole("dialog", { name: "Analytics consent" }).getByRole("button", { name: "No thanks" }).click();
  await t.until(() => row("SELECT count(*) n FROM page_views WHERE consent_mode='denied'").n === 1, "declined recorded");
  await Promise.all([decision(no), no.goto(`${originA}/pricing`)]);
  assert.equal(await no.getByRole("dialog", { name: "Analytics consent" }).count(), 0);
  assert.equal(await no.evaluate((site) => localStorage.getItem(`analytico:${site}:visitor`), publicId), null);
  // Nothing beyond Lite was stored for them: no visitors, no replays.
  assert.equal(row("SELECT count(*) n FROM visitors").n, 3);

  // A visitor withdraws, then asks to be forgotten.
  await us.evaluate(() => analytico.forget());
  await t.until(() => row("SELECT count(*) n FROM visitors").n === 2, "forgotten visitor removed");
  assert.equal(await us.evaluate((site) => localStorage.getItem(`analytico:${site}:consent`), publicId), "denied");

  // ---------------------------------------------------------------- the heatmap overlay on the live site

  await page.goto(`${originA}/shop/heatmaps`);
  await page.locator(".heat-card", { hasText: "/pricing" }).waitFor();
  const overlayLink = await page.locator(".heat-card", { hasText: "/pricing" }).getByRole("link", { name: "Open on site ↗" }).getAttribute("href");
  const overlayTab = await owner.newPage();
  await overlayTab.goto(`${originA}${overlayLink}`);
  await overlayTab.waitForURL(/#analytico-heatmap=/);
  const note = overlayTab.locator("#analytico-overlay").locator(".note");
  await t.until(async () => /clicks/.test(await note.textContent()), "overlay draws clicks");
  assert.match(await note.textContent(), /^\d+ clicks · \d+ views/);
  await overlayTab.close();

  // ---------------------------------------------------------------- workspace screens

  const visit = async (path, text) => {
    await page.goto(`${originA}${path}`);
    await page.getByText(text, { exact: false }).first().waitFor();
  };
  await visit("/shop", "Returning visitors");
  await page.locator(".country-row", { hasText: "Germany" }).waitFor();
  // Sent by the browser and the server, the order counts once, everywhere.
  await page.locator(".product-row", { hasText: "Seed starter kit" }).getByText("1 order", { exact: true }).waitFor();
  const purchased = JSON.parse(t.cli("report", "goals", "shop", "--json")).find((goal) => goal.goal === "purchased");
  assert.equal(purchased.completions, 1, JSON.stringify(purchased));
  assert.match(await page.locator(".sidebar-meta").textContent(), /Full · \d+% consented · UTC/);
  await visit("/shop/revenue", "Orders");
  assert.equal((await page.locator(".metric", { hasText: "Orders" }).locator(".metric-value").textContent()).trim(), "1");
  assert.match(await page.locator(".metric", { hasText: "Revenue" }).locator(".metric-value").textContent(), /€45/);
  const scopedRevenue = JSON.parse(t.cli("report", "overview", "shop", "--path", "/checkout", "--json"))[0];
  assert.deepEqual([scopedRevenue.orders, scopedRevenue.revenue_minor], [1, 4500]);
  const products = JSON.parse(t.cli("report", "revenue", "shop", "--json"));
  const kit = products.find((item) => item.product_id === "seed-kit");
  assert.deepEqual([kit.orders, kit.revenue_minor], [1, 3500]);
  // The server's copy of the order wins, but the visit, and so the source, come from the browser's.
  assert.deepEqual(await page.locator(".source-money strong").allTextContents(), ["Newsletter"]);
  // Browser events carry their sender's traffic class; server events none.
  assert.deepEqual(rows("SELECT DISTINCT source,traffic_class FROM events WHERE site_id=1 AND name IN ('purchase','payment_confirmed') ORDER BY 1").map((entry) => ({ ...entry })), [{ source: "browser", traffic_class: "human_like" }, { source: "server", traffic_class: null }]);
  await page.locator("td", { hasText: "Garden guide" }).waitFor();
  await visit("/shop/acquisition?tab=campaigns", "Confirmed revenue");
  assert.match(await page.getByText("Confirmed revenue", { exact: true }).locator("..").textContent(), /€45/);
  // Spend billed in another currency stays in it: revenue keeps the
  // website's, and no return on spend mixes the two.
  const otherSpend = t.db("analytico.db", {});
  otherSpend.prepare("INSERT INTO campaign_spend(site_id,spend_date,source,campaign,content,amount_minor,currency,created_at_ms) VALUES(1,?,'','usd-only','',10000,'USD',?)").run(new Date().toISOString().slice(0, 10), Date.now());
  await visit("/shop/acquisition?tab=campaigns", "Confirmed revenue");
  const usdRow = page.locator("tbody tr", { hasText: "usd-only" });
  assert.match(await usdRow.locator(".edit-cell").textContent(), /\$100/);
  assert.equal((await usdRow.locator("td").last().textContent()).trim(), "—");
  assert.match(await page.getByText("Confirmed revenue", { exact: true }).locator("..").textContent(), /€45/);
  assert.match(await page.getByText("Return on ad spend", { exact: true }).locator("..").textContent(), /—/);
  otherSpend.exec("DELETE FROM campaign_spend WHERE campaign='usd-only'");
  otherSpend.close();
  await visit("/shop/retention", "Weekly cohorts");
  // Computed once a day, then served from the cache.
  assert.equal(row("SELECT day FROM cache WHERE site_id=1 AND name='retention'").day, new Date().toISOString().slice(0, 10));
  await visit("/shop/audience", "Where they are");
  await page.locator(".country-row", { hasText: "Germany" }).first().waitFor();
  await visit("/shop/pages?tab=outbound", "partner.example");
  await visit("/shop/pages?tab=downloads", "menu.pdf");
  await visit("/shop/search", "garden tools");
  await visit("/shop/errors", "ReferenceError");
  await visit("/shop/funnels?tab=forms", "signup");
  await page.locator("td.mono", { hasText: "company" }).waitFor();
  await visit("/shop/sessions?signal=recorded", "Sessions & replays");
  await page.getByText("Purchased €45", { exact: true }).waitFor();
  await page.locator("tr", { hasText: "Rage click" }).locator("a.btn-replay").first().click();
  await page.waitForURL(/\/shop\/replays\//);
  await page.locator(".player.loaded").waitFor();
  assert.ok(await page.locator(".player-frame iframe").count() >= 1);
  await page.locator("[data-play]").click();
  await page.locator(".tl-seek", { hasText: "Rage click" }).waitFor();

  // People: one person, two devices; then deletion on request.
  await visit("/shop/people?segment=identified", "identified");
  assert.match(await page.locator("tr", { hasText: "user " }).first().textContent(), /€45/);
  await page.locator("tr", { hasText: "user " }).first().click();
  await page.getByText("2 devices").waitFor();
  assert.match(await page.locator(".split-person .grid-4").getByText("Revenue", { exact: true }).locator("..").textContent(), /€45/);
  await page.locator(".journey-card").getByText("Purchased €45", { exact: true }).waitFor();
  const exported = await (await page.request.get(page.url() + "?format=json")).json();
  assert.equal(exported.visitors.length, 2);
  assert.ok(exported.page_views.length >= 5);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: /^Delete user/ }).click();
  await page.locator(".toast", { hasText: "Deleted user" }).waitFor();
  assert.equal(row("SELECT count(*) n FROM page_views WHERE visitor_id=?", visitorA).n, 0);
  assert.equal(row("SELECT count(*) n FROM events WHERE user_hash=?", userHash).n, 0);
  assert.equal(replays.prepare("SELECT count(*) n FROM replays WHERE visitor_id=?").get(visitorA).n, 0);
  // Aggregates without identifiers stay.
  assert.ok(row("SELECT count(*) n FROM click_cells").n >= 2);

  // ---------------------------------------------------------------- teams, public links, API, audit

  await page.goto(`${originA}/settings/team`);
  await page.getByPlaceholder("name@example.com").fill("viewer@example.test");
  await page.locator("form.invite select[name=role]").selectOption("viewer");
  await page.locator("form.invite select[name=site]").selectOption({ label: "Only blog.example" });
  await page.getByRole("button", { name: "Invite" }).click();
  const viewerLink = await page.locator("input[readonly]").inputValue();
  const viewerContext = await newContext();
  const viewer = await viewerContext.newPage();
  await viewer.goto(viewerLink);
  await viewer.getByRole("button", { name: "Other ways to sign in" }).click();
  await viewer.getByRole("link", { name: /Choose a password/ }).click();
  await viewer.getByLabel("Password").fill("correct horse battery");
  await viewer.getByRole("button", { name: "Continue" }).click();
  await viewer.waitForURL(`${originA}/blog`);
  // The shop doesn't exist for them, and settings beyond sign-in are closed.
  assert.equal((await viewer.goto(`${originA}/shop`)).status(), 404);
  assert.equal((await viewer.goto(`${originA}/settings/team`)).status(), 403);
  for (const [action, form] of [
    ["primary", { method: "passkey" }],
    ["toggle", { method: "passkey" }],
    ["provider", { provider: "google", client_id: "blocked", client_secret: "blocked", issuer: originA }],
  ]) {
    const response = await viewerContext.request.post(`${originA}/settings/signin/${action}`, { form, headers: { origin: originA }, maxRedirects: 0 });
    assert.equal(response.status(), 403, action);
  }
  await viewer.goto(`${originA}/blog`);
  assert.equal(await viewer.locator("#site-menu .menu-item", { hasText: "shop" }).count(), 0);
  await viewerContext.close();

  await page.goto(`${originA}/shop`);
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Share publicly…" }).click();
  await page.locator("#share-dialog").getByLabel("Password (optional)").fill("open sesame");
  await page.locator("#share-dialog").getByRole("button", { name: "Create public link" }).click();
  const shareToast = await page.locator(".toast", { hasText: "Public link ready" }).textContent();
  const shareUrl = /(http\S+\/share\/[0-9a-f]{64})/.exec(shareToast)[1];
  const outsider = await newContext();
  const shared = await outsider.newPage();
  await shared.goto(shareUrl);
  await shared.getByLabel("Password").fill("open sesame");
  await shared.getByRole("button", { name: "View" }).click();
  await shared.getByRole("heading", { name: "Last 7 days" }).waitFor();
  await shared.locator(".metric", { hasText: "Page views" }).waitFor();
  await shared.locator(".country-row", { hasText: "United States" }).waitFor();
  await outsider.close();

  await page.goto(`${originA}/settings/api?site=shop`);
  await page.getByLabel("Key name").fill("Looker Studio");
  await page.getByRole("button", { name: "Create key" }).click();
  const key = await page.getByLabel("New API key").inputValue();
  const api = (path) => fetch(`${originA}/api/v1${path}`, { headers: { authorization: `Bearer ${key}` } });
  // The apps read the same cached retention numbers as the workspace.
  const retention = await (await api("/sites/shop/retention")).json();
  assert.match(retention.first_week, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual([retention.active.length, retention.cohorts.length, retention.cohorts[0].length], [8, 8, 8]);
  assert.equal(JSON.parse(row("SELECT value FROM cache WHERE site_id=1 AND name='retention'").value).first_week, retention.first_week);
  assert.deepEqual((await (await api("/sites")).json()).sites.map((site) => site.slug).sort(), ["blog", "shop"]);
  const breakdown = await (await api("/sites/shop/breakdown?dimension=country&range=7d")).json();
  assert.ok(breakdown.rows.some((entry) => entry.value === "US"));
  assert.match(await (await api("/sites/shop/breakdown?dimension=page&format=csv")).text(), /^"value","page_views"/);
  assert.equal((await fetch(`${originA}/api/v1/sites`)).status, 401);
  // One engine: the CLI and the read API return the same rows for the same view.
  for (const [name, extra] of [["overview", []], ["pages", []], ["goals", []], ["errors", []], ["breakdown", ["dimension", "country"]]]) {
    const query = extra.length ? `&${extra[0]}=${extra[1]}` : "";
    const fromApi = (await (await api(`/sites/shop/${name}?range=7d${query}`)).json()).rows;
    const fromCli = JSON.parse(t.cli("report", name, "shop", "--range", "7d", ...(extra.length ? [`--${extra[0]}`, extra[1]] : []), "--json"));
    assert.deepEqual(fromCli, fromApi, name);
  }

  await page.goto(`${originA}/settings/audit`);
  for (const text of ["Invited viewer@example.test as Viewer", "Shared", "Created API key", "Session replay at 100%", "user "]) {
    await page.locator("td", { hasText: text }).first().waitFor();
  }

  // ---------------------------------------------------------------- integrations

  await page.goto(`${originA}/settings/signin`);
  await page.locator(".method-row", { hasText: "Google" }).getByRole("link", { name: "Set up" }).click();
  const provider = page.locator("#provider-dialog");
  await provider.getByLabel("Client ID").fill("test-client");
  await provider.getByLabel("Client secret").fill("test-secret");
  await provider.locator("summary").click();
  await provider.getByLabel("Issuer").fill(`${fakeBase}`);
  await provider.getByRole("button", { name: "Save and link Google" }).click();
  await page.waitForURL(/\/settings\/signin$/);

  const integration = (id) => page.locator(`section.integration#${id}`);
  const connect = async (id) => {
    await page.goto(`${originA}/settings/integrations?site=shop`);
    await integration(id).getByRole("link", { name: "Connect with Google" }).click();
    await page.waitForURL(/\/settings\/integrations/);
    await page.locator(".toast", { hasText: "connected" }).waitFor();
  };
  const configure = async (id, fields, button) => {
    const card = integration(id);
    if ((await card.locator("details.integration-form").getAttribute("open")) === null) await card.locator("summary.btn").click();
    for (const [name, value] of Object.entries(fields)) await card.locator(`[name=${name}]`).fill(value);
    await card.locator("details:not(.integration-form) summary").click();
    await card.locator("[name=api]").fill(`${fakeBase}`);
    await page.evaluate(() => document.querySelectorAll(".toast").forEach((toast) => toast.remove()));
    await card.getByRole("button", { name: button }).click();
    await page.locator(".toast").waitFor();
    return page.locator(".toast").textContent();
  };
  await connect("search_console");
  assert.match(await configure("search_console", { property: "sc-domain:shop.example" }, "Sync now"), /3 query rows/);
  assert.deepEqual({ ...row("SELECT clicks,impressions,position_x10 p FROM search_queries WHERE query='malformed numbers'") }, { clicks: 0, impressions: 0, p: 0 });
  await visit("/shop/search", "urban garden ideas");

  await connect("ga4");
  assert.match(await configure("ga4", { property: "318000000" }, "Import history"), /Google Analytics import: \d+ months/);
  // Its progress is kept: importing again finds nothing left to do.
  await page.goto(`${originA}/settings/integrations?site=shop`);
  assert.match(await configure("ga4", { property: "318000000" }, "Import history"), /Google Analytics import: 0 months, 0 rows/);
  const imported = row("SELECT sum(views) v FROM imported_daily WHERE dim='total'").v;
  assert.ok(imported >= 120);
  await page.goto(`${originA}/shop?range=90d`);
  await page.getByText("includes imported Google Analytics history").waitFor();

  // Purchases after ad clicks, from visitors who don't need to be asked (US).
  for (const [param, order] of [["gclid=EAIaIQ-ads", "G-1"], ["fbclid=IwAR-meta", "M-1"]]) {
    const buyer = await (await newContext()).newPage();
    await Promise.all([decision(buyer), buyer.goto(`${originB}/checkout?${param}`)]);
    await t.until(() => buyer.evaluate((site) => !!localStorage.getItem(`analytico:${site}:visitor`), publicId), "buyer remembered");
    await buyer.evaluate((id) => analytico.track("purchase", {}, { value_minor: 1999, currency: "EUR", order_id: id }), order);
    await Promise.all([decision(buyer), buyer.goto(`${originB}/welcome`)]);
    await t.until(() => row("SELECT count(*) n FROM events WHERE order_id=?", order).n === 1, "ad purchase");
  }
  // A buyer who withdraws before the sync sends the ad platforms nothing.
  const withdrawing = await (await newContext()).newPage();
  await Promise.all([decision(withdrawing), withdrawing.goto(`${originB}/checkout?gclid=EAIaIQ-withdrawn`)]);
  await t.until(() => withdrawing.evaluate((site) => !!localStorage.getItem(`analytico:${site}:visitor`), publicId), "withdrawing buyer remembered");
  await withdrawing.evaluate(() => analytico.track("purchase", {}, { value_minor: 500, currency: "EUR", order_id: "G-2" }));
  await Promise.all([decision(withdrawing), withdrawing.goto(`${originB}/welcome`)]);
  await t.until(() => row("SELECT count(*) n FROM events WHERE order_id='G-2'").n === 1, "withdrawing buyer's purchase");
  await withdrawing.evaluate(() => analytico.consent("denied"));
  await t.until(() => row("SELECT count(*) n FROM page_views WHERE click_id LIKE '%withdrawn'").n === 0, "click ID gone with consent");
  await connect("google_ads");
  const adsSettings = { customer_id: "123-456-7890", developer_token: "dev-token", conversion_action: "customers/1234567890/conversionActions/1" };
  assert.match(await configure("google_ads", adsSettings, "Sync now"), /rejected/);
  await page.goto(`${originA}/settings/integrations?site=shop`);
  assert.match(await configure("google_ads", adsSettings, "Sync now"), /1 cost rows in, 1 conversion out/);
  assert.equal(row("SELECT amount_minor a FROM campaign_spend WHERE source='google'").a, 1250);
  assert.deepEqual(received.ads[0].conversions.map((entry) => [entry.gclid, entry.orderId, entry.conversionValue]), [["EAIaIQ-ads", "G-1", 19.99]]);

  await page.goto(`${originA}/settings/integrations?site=shop`);
  assert.match(await configure("meta", { pixel_id: "777", ad_account: "act_888", access_token: "meta-token" }, "Sync now"), /Meta synced: 1 cost rows in, 1 conversion out/);
  assert.equal(row("SELECT amount_minor a FROM campaign_spend WHERE source='meta'").a, 4050);
  const metaEvent = received.meta[0].data[0];
  assert.deepEqual(Object.keys(metaEvent.user_data), ["fbc"]);
  assert.match(metaEvent.user_data.fbc, /^fb\.1\.\d+\.IwAR-meta$/);
  assert.deepEqual(metaEvent.custom_data, { value: 19.99, currency: "EUR" });
  // A busy day's orders all go out, a batch at a time. (Confirmed by the
  // server: not the "purchased" goal the webhooks below count.)
  const bulk = t.db("analytico.db", {});
  const bulkAt = Date.now();
  const bulkDay = new Date(bulkAt).toISOString().slice(0, 10);
  const bulkView = bulk.prepare(`INSERT INTO page_views(site_id,event_id,page_id,session_id,occurred_at_ms,received_at_ms,received_date,visitor_day_id,tracking_mode,path,tracker_version,consent_mode,internal,browser,operating_system,device,traffic_class,click_id)
    VALUES(1,?,?,?,?,?,?,?,'full','/checkout','2','granted',0,'chrome','linux','desktop','human_like',?)`);
  const bulkOrder = bulk.prepare(`INSERT INTO events(site_id,event_id,page_id,session_id,source,occurred_at_ms,received_at_ms,received_date,tracking_mode,name,tracker_version,consent_mode,internal,value_minor,currency,properties_json,order_id)
    VALUES(1,?,?,?,'server',?,?,?,'full','payment_confirmed','backend','server',0,100,'EUR','{}',?)`);
  for (let index = 0; index < 201; index++) {
    const [bulkPage, bulkSession] = [randomUUID(), randomUUID()];
    bulkView.run(randomUUID(), bulkPage, bulkSession, bulkAt, bulkAt, bulkDay, index.toString(16).padStart(16, "0"), `gclid:bulk-${index}`);
    bulkOrder.run(randomUUID(), bulkPage, bulkSession, bulkAt, bulkAt, bulkDay, `BULK-${index}`);
  }
  bulk.close();
  const uploadsBefore = received.ads.length;
  await page.goto(`${originA}/settings/integrations?site=shop`);
  assert.match(await configure("google_ads", adsSettings, "Sync now"), /201 conversions out/);
  assert.deepEqual(received.ads.slice(uploadsBefore).map((upload) => upload.conversions.length), [200, 1]);

  // Slack and a signed webhook: a test message, then a goal as it happens.
  await page.goto(`${originA}/settings/integrations?site=shop`);
  const channels = integration("channels");
  await channels.locator("summary.btn").click();
  await channels.getByRole("textbox", { name: "Name" }).fill("#marketing");
  await channels.getByRole("textbox", { name: "URL" }).fill(`${fakeBase}/slack`);
  await channels.getByRole("button", { name: "Add and send a test" }).click();
  await page.locator(".toast", { hasText: "Slack connected" }).waitFor();
  assert.match(received.slack[0].text, /connected/);
  await page.goto(`${originA}/settings/integrations?site=shop`);
  await integration("channels").locator("summary.btn").click();
  await integration("channels").getByRole("radio", { name: /^Webhook/ }).check();
  await integration("channels").getByRole("textbox", { name: "Name" }).fill("Orders");
  await integration("channels").getByRole("textbox", { name: "URL" }).fill(`${fakeBase}/hook`);
  await integration("channels").getByRole("button", { name: "Add and send a test" }).click();
  const webhookSecret = /secret \(shown once\): ([0-9a-f]{64})/.exec(await page.locator(".toast").textContent())[1];
  const goalVisitor = await (await newContext()).newPage();
  await Promise.all([decision(goalVisitor), goalVisitor.goto(`${originB}/welcome`)]);
  await goalVisitor.evaluate(() => analytico.track("purchase", {}, { value_minor: 2500, currency: "EUR", order_id: "B-7" }));
  await goalVisitor.goto(`${originB}/checkout`);
  const goalHook = await t.until(() => received.hook.find((entry) => entry.body.includes('"goal"')), "goal webhook", 45000);
  assert.equal(createHmac("sha256", Buffer.from(webhookSecret, "hex")).update(`${goalHook.timestamp}.${goalHook.body}`).digest("hex"), goalHook.signature);
  assert.doesNotMatch(goalHook.body, /visitor|session|198\.51/);

  // The daily export writes gzip CSV files next to the database.
  await page.goto(`${originA}/settings/integrations?site=shop`);
  await integration("export").getByRole("button", { name: "Export yesterday now" }).click();
  await page.locator(".toast", { hasText: "Exported 6 files" }).waitFor();
  const day = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  assert.deepEqual((await readdir(join(t.data, "exports", "shop", day))).sort(), ["events.csv.gz", "order_items.csv.gz", "page_views.csv.gz"]);
  // Erasing someone rewrites the exported days they were in (an event of
  // theirs yesterday, so yesterday's page views stay as the rollups expect),
  // and a webhook that fails is tried once per delivery run, not per goal.
  let refused = 0;
  const refusing = await t.standIn(({ json }) => { refused += 1; json({}, 500); });
  await page.goto(`${originA}/settings/integrations?site=shop`);
  await integration("channels").locator("summary.btn").click();
  await integration("channels").getByRole("radio", { name: /^Webhook/ }).check();
  await integration("channels").getByRole("textbox", { name: "Name" }).fill("Refusing");
  await integration("channels").getByRole("textbox", { name: "URL" }).fill(`${refusing}/hook`);
  await integration("channels").getByRole("button", { name: "Add and send a test" }).click();
  await page.locator(".toast", { hasText: "Webhook added" }).waitFor();
  const erased = randomUUID();
  const exportedAt = Date.parse(day) + 7200000;
  const seeding = t.db("analytico.db", {});
  seeding.prepare("INSERT INTO events(site_id,event_id,source,occurred_at_ms,received_at_ms,received_date,tracking_mode,name,tracker_version,consent_mode,internal,properties_json,visitor_id) VALUES(1,?,'browser',?,?,?,'full','exported_check','2','analytics',0,'{}',?)").run(randomUUID(), exportedAt, exportedAt, day, erased);
  seeding.close();
  await page.goto(`${originA}/settings/integrations?site=shop`);
  await integration("export").getByRole("button", { name: "Export yesterday now" }).click();
  await page.locator(".toast", { hasText: "Exported 6 files" }).waitFor();
  const exportedEvents = async () => { try { return gunzipSync(await readFile(join(t.data, "exports", "shop", day, "events.csv.gz"))).toString(); } catch { return null; } };
  assert.ok((await exportedEvents()).includes(erased));
  const delivered = received.hook.length;
  const batch = JSON.stringify({ v: 2, site: publicId, sent_at_ms: Date.now(), records: [{ type: "forget", visitor_id: erased }, { type: "event", name: "purchase", properties: {} }, { type: "event", name: "purchase", properties: {} }].map((record) => ({ event_id: randomUUID(), occurred_at_ms: Date.now(), tracking_mode: "full", consent_mode: "server", tracker_version: "backend", release_id: "", internal: false, ...record })) });
  assert.equal((await fetch(`http://127.0.0.1:${t.port}/i`, { method: "POST", headers: { "content-type": "application/json", ...t.sign("shop", batch) }, body: batch })).status, 204);
  await t.until(async () => { const text = await exportedEvents(); return text !== null && !text.includes(erased); }, "export rewritten without the erased visitor", 45000);
  assert.match(await exportedEvents(), /^received_at_ms,event_id,page_id,session_id,visitor_id,/);
  await t.until(() => received.hook.length === delivered + 2, "two goals delivered", 45000);
  assert.equal(refused, 2);

  // Rollups: a closed day is summarised once by the background job and reads
  // exactly like its raw rows (25 views by 10 visitor-days from NL).
  // Yesterday closes 30 minutes after midnight UTC, and today's summary waits
  // for it: in that window the job rightly has nothing to do yet.
  const sinceMidnight = Date.now() % 86400000;
  if (sinceMidnight < 31 * 60000) await delay(31 * 60000 - sinceMidnight);
  const writer = t.db("analytico.db", {});
  const yesterdayAt = Date.now() - Date.now() % 86400000 - 86400000 + 3600000;
  const yesterday = new Date(yesterdayAt).toISOString().slice(0, 10);
  // Five visits of five pages each, with Web Vitals, for Paths and Performance.
  const insert = writer.prepare(`INSERT INTO page_views(site_id,event_id,page_id,session_id,occurred_at_ms,received_at_ms,received_date,visitor_day_id,tracking_mode,path,tracker_version,consent_mode,internal,country,browser,operating_system,device,traffic_class)
    VALUES(1,?,?,?,?,?,?,?,'full',?,'2','pending',0,'NL','chrome','linux','desktop','human_like')`);
  const summary = writer.prepare(`INSERT INTO page_summaries(site_id,event_id,page_id,session_id,occurred_at_ms,received_at_ms,tracking_mode,visible_ms,active_ms,interaction_count,max_scroll,sections_json,selection_count,copy_count,outbound_clicks,downloads,form_attempts,ttfb_ms,inp_ms,tracker_version,consent_mode,internal)
    VALUES(1,?,?,?,?,?,'full',1000,1000,1,50,'["intro"]',0,0,0,0,0,200,?,'2','pending',0)`);
  const archivePaths = ["/archive", "/archive/a", "/archive/b", "/archive/a", "/archive"];
  const spanning = row("SELECT session_id s FROM page_views WHERE site_id=1 AND session_id IS NOT NULL ORDER BY received_at_ms DESC LIMIT 1").s;
  for (let index = 0; index < 25; index++) {
    const page = randomUUID();
    const session = index < 5 ? spanning : `archive-visit-${Math.floor(index / 5)}`;
    insert.run(randomUUID(), page, session, yesterdayAt + index, yesterdayAt + index, yesterday, (index % 10).toString(16).padStart(16, "0"), archivePaths[index % 5]);
    // Multiples of 10 below 1000 are already rounded the way the summaries round.
    summary.run(randomUUID(), page, session, yesterdayAt + index, yesterdayAt + index, 40 + index * 30);
  }
  writer.close();
  await t.until(() => row("SELECT count(*) n FROM rollup_days WHERE day=?", yesterday).n === 1, "yesterday summarised", 90000);
  assert.deepEqual({ ...row("SELECT views,visitors FROM rollups WHERE day=? AND dim='country' AND key='NL'", yesterday) }, { views: 25, visitors: 10 });
  // Paths, Performance and Errors read the summary and the raw rows after it
  // exactly like raw rows alone.
  const human = "site_id=1 AND internal=0 AND traffic_class IN ('human_like','unknown') AND received_at_ms>=?";
  const weekFrom = Date.now() - Date.now() % 86400000 - 6 * 86400000;
  const rankValue = async (card, name) => Number((await page.locator("section.card", { has: page.locator("h2", { hasText: card }) })
    .locator(".rank-row", { has: page.locator(".rank-name span", { hasText: new RegExp(`^${name}$`) }) }).locator(".rank-value").textContent()).replace(/,/g, ""));
  await page.goto(`${originA}/shop/sessions?tab=paths&range=7d&from=${encodeURIComponent("/archive/a")}`);
  const ordered = `WITH f AS (SELECT path,lead(path) OVER w nxt,row_number() OVER w rn FROM page_views WHERE ${human} AND session_id IS NOT NULL WINDOW w AS (PARTITION BY received_date,session_id ORDER BY occurred_at_ms,received_at_ms))`;
  assert.equal(await rankValue("Entry pages", "/archive"), row(`${ordered} SELECT count(*) n FROM f WHERE rn=1 AND path='/archive'`, weekFrom).n);
  assert.equal(await rankValue("Exit pages", "/archive"), row(`${ordered} SELECT count(*) n FROM f WHERE nxt IS NULL AND path='/archive'`, weekFrom).n);
  assert.equal(await rankValue("Next from", "/archive/b"), 5);
  assert.equal(await rankValue("Next from", "/archive"), 5);
  // A filter picks visits, never single pages out of them.
  await page.goto(`${originA}/shop/sessions?tab=paths&range=7d&from=${encodeURIComponent("/archive/a")}&f=${encodeURIComponent("page:/archive/a")}`);
  assert.equal(await rankValue("Next from", "/archive/b"), 5);
  await page.goto(`${originA}/shop/performance?range=7d&vital=inp`);
  const inp = rows(`SELECT ps.inp_ms v FROM page_views pv JOIN page_summaries ps ON ps.site_id=pv.site_id AND ps.page_id=pv.page_id WHERE pv.${human.replaceAll(" AND ", " AND pv.")} AND ps.inp_ms IS NOT NULL ORDER BY 1`, weekFrom).map((sample) => sample.v);
  // Summarised samples are rounded up to two significant figures: between the exact and the rounded p75.
  const p75 = (list) => list.toSorted((a, b) => a - b)[Math.max(Math.ceil(list.length * 0.75), 1) - 1];
  const roundedUp = (v) => v < 100 ? v : v < 1000 ? Math.ceil(v / 10) * 10 : Math.ceil(v / 100) * 100;
  const shownInp = Number.parseInt(await page.locator("section.card", { hasText: "Interaction to Next Paint" }).locator(".metric-value-l").nth(1).textContent(), 10);
  assert.ok(shownInp >= p75(inp) && shownInp <= p75(inp.map(roundedUp)), `INP p75 ${shownInp} ms, raw samples ${inp}`);
  await page.goto(`${originA}/shop/pages?range=7d&page=${encodeURIComponent("/archive")}`);
  assert.equal((await page.locator(".metrics-sheet .metric", { hasText: "Views" }).locator(".metric-value").textContent()).trim(), String(row(`SELECT count(*) n FROM page_views WHERE ${human} AND path='/archive'`, weekFrom).n));
  assert.equal((await page.locator(".row", { hasText: "intro" }).locator(".reach-pct").textContent()).trim(), "100%");
  // Only a page path opens the sheet: its "Open page" joins it to the site.
  await page.goto(`${originA}/shop/pages?range=7d&page=${encodeURIComponent(".evil.example/login")}`);
  assert.equal(await page.locator(".metrics-sheet").count(), 0);
  await page.goto(`${originA}/shop/errors?range=7d`);
  const visits = row(`SELECT count(DISTINCT received_date||char(31)||coalesce(session_id,page_id)) n FROM page_views WHERE ${human}`, weekFrom).n;
  assert.match(await page.locator(".card", { hasText: "Sessions with an error" }).textContent(), new RegExp(` of ${visits.toLocaleString("en-US")}`));
  const rolledCountries = await (await api("/sites/shop/breakdown?dimension=country&range=7d")).json();
  const netherlands = rolledCountries.rows.find((entry) => entry.value === "NL");
  assert.deepEqual([netherlands.page_views, netherlands.visitor_days], [25, 10]);
  const overview = (await (await api("/sites/shop/overview?range=7d")).json()).rows[0];
  // Live rows (raw today, rolled up yesterday) plus the imported history of the week.
  const weekStart = Date.now() - Date.now() % 86400000 - 6 * 86400000;
  const live = row("SELECT count(*) n FROM page_views WHERE internal=0 AND traffic_class IN ('human_like','unknown') AND received_at_ms>=?", weekStart).n;
  const history = row("SELECT coalesce(sum(views),0) n FROM imported_daily WHERE dim='total' AND day>=?", new Date(weekStart).toISOString().slice(0, 10)).n;
  assert.equal(overview.page_views, live + history);
  const rawSessions = row("SELECT count(DISTINCT received_date||char(31)||session_id) n FROM page_views WHERE internal=0 AND traffic_class IN ('human_like','unknown') AND received_at_ms>=?", weekStart).n;
  const filteredSessions = (await (await api(`/sites/shop/overview?range=7d&f=${encodeURIComponent("page!:/absent")}`)).json()).rows[0].sessions;
  assert.deepEqual([overview.sessions, filteredSessions], [rawSessions, rawSessions]);

  // Today is summarised up to a recent cut; raw rows after it count people
  // the summary already saw once. Forget today's summary so the job cuts
  // after the traffic so far, then add one returning and one new visitor-day.
  const today = new Date().toISOString().slice(0, 10);
  const dayStart = Date.now() - Date.now() % 86400000;
  const forgetting = t.db("analytico.db", {});
  forgetting.prepare("DELETE FROM rollup_days WHERE day=?").run(today);
  forgetting.close();
  const forgotAt = Date.now();
  const cut = await t.until(() => row("SELECT until_ms FROM rollup_days WHERE day=? AND until_ms>?", today, forgotAt - 60000)?.until_ms, "today summarised", 90000);
  const seen = row("SELECT visitor_day_id FROM page_views WHERE received_at_ms>=? AND received_at_ms<? AND internal=0 AND traffic_class IN ('human_like','unknown') LIMIT 1", dayStart, cut).visitor_day_id;
  const late = t.db("analytico.db", {});
  const lateInsert = late.prepare(`INSERT INTO page_views(site_id,event_id,page_id,occurred_at_ms,received_at_ms,received_date,visitor_day_id,tracking_mode,path,tracker_version,consent_mode,internal,country,browser,operating_system,device,traffic_class)
    VALUES(1,?,?,?,?,?,?,'full','/late','2','pending',0,'NL','chrome','linux','desktop','human_like')`);
  for (const visitorDay of [seen, "f".repeat(16)]) lateInsert.run(randomUUID(), randomUUID(), Date.now(), Date.now(), today, visitorDay);
  late.close();
  const exact = row("SELECT count(*) views,count(DISTINCT received_date||visitor_day_id) visitors FROM page_views WHERE internal=0 AND traffic_class IN ('human_like','unknown') AND received_at_ms>=?", weekStart);
  const historyVisitors = row("SELECT coalesce(sum(visitors),0) n FROM imported_daily WHERE dim='total' AND day>=?", new Date(weekStart).toISOString().slice(0, 10)).n;
  const afterCut = (await (await api("/sites/shop/overview?range=7d")).json()).rows[0];
  assert.deepEqual([afterCut.page_views, afterCut.visitor_days], [exact.views + history, exact.visitors + historyVisitors]);

  // A dashboard link keeps its selected widgets and disclosure setting.
  await page.goto(`${originA}/shop/dashboards`);
  await page.getByRole("button", { name: "Create dashboard", exact: true }).click();
  await page.waitForURL(/\/shop\/dashboards\/\d+\?edit=1$/);
  const dashboardPath = new URL(page.url()).pathname;
  await Promise.all([
    page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === `${dashboardPath}/save`),
    page.locator('.dash-tile[data-key="metrics"]').getByRole("button", { name: "Remove widget" }).click(),
  ]);
  await page.getByRole("button", { name: "Share publicly…", exact: true }).click();
  await page.locator("#share-dialog").getByRole("button", { name: "Create public link" }).click();
  const firstPublic = /(http\S+\/share\/[0-9a-f]{64})/.exec(await page.locator(".toast", { hasText: "Public link ready" }).last().textContent())[1];
  const publicContext = await newContext();
  const publicPage = await publicContext.newPage();
  await publicPage.goto(firstPublic);
  await publicPage.getByRole("heading", { name: "Website pulse", exact: true }).waitFor();
  assert.equal(await publicPage.locator(".metric").count(), 0);
  assert.equal(await publicPage.getByRole("heading", { name: "Top pages", exact: true }).count(), 0);
  await page.goto(`${originA}${dashboardPath}`);
  await page.getByRole("button", { name: "Share publicly…", exact: true }).click();
  await page.locator("#share-dialog").getByLabel("Show page paths and sources").check();
  await page.locator("#share-dialog").getByRole("button", { name: "Create public link" }).click();
  const detailedPublic = /(http\S+\/share\/[0-9a-f]{64})/.exec(await page.locator(".toast", { hasText: "Public link ready" }).last().textContent())[1];
  await publicPage.goto(detailedPublic);
  await publicPage.getByRole("heading", { name: "Top pages", exact: true }).waitFor();
  assert.deepEqual(await publicPage.locator(".dash-tile").evaluateAll((tiles) => tiles.map((tile) => tile.dataset.key)), ["trend", "pages", "sources"]);
  assert.equal(await publicPage.locator("form, a[href*='/shop/']").count(), 0);
  await publicContext.close();

  // Collector minimization applies even without the generated tracker.
  const privacyNow = Date.now();
  const privacyBase = { occurred_at_ms: privacyNow, tracking_mode: "full", consent_mode: "pending", tracker_version: "2", release_id: "", internal: false };
  const privacyRecords = [
    ...[["/privacy/email", "reader@example.test"], ["/privacy/number", "12 34-56"], ["/privacy/phone", "06.12.34.56.78"], ["/privacy/term", "  GARDEN   TOOLS  "]].map(([path, search_term]) => ({ ...privacyBase, event_id: randomUUID(), page_id: randomUUID(), type: "page_view", path, search_term, search_results: 0 })),
    { ...privacyBase, event_id: randomUUID(), page_id: randomUUID(), type: "error", path: "/privacy/error", message: "ReferenceError: reader@example.test", file: "https://assets.example.test/app.js?version=fixture" },
    { ...privacyBase, event_id: randomUUID(), page_id: randomUUID(), type: "page_view", path: "/privacy/unsubscribe/reader@example.test", utm_source: "newsletter", utm_content: "reader%40example.test" },
  ];
  const minimized = await fetch(`${originA}/e`, { method: "POST", headers: { origin: originA, "content-type": "text/plain", "user-agent": "Chrome/140" }, body: JSON.stringify({ v: 2, site: publicId, sent_at_ms: privacyNow, records: privacyRecords }) });
  assert.equal(minimized.status, 200);
  assert.deepEqual(rows("SELECT search_term FROM page_views WHERE path LIKE '/privacy/%' ORDER BY path").map((item) => item.search_term), [null, null, null, "garden tools", null]);
  assert.deepEqual({ ...row("SELECT path,utm_source,utm_content FROM page_views WHERE path LIKE '/privacy/unsubscribe/%'") }, { path: "/privacy/unsubscribe/[email]", utm_source: "newsletter", utm_content: null });
  assert.deepEqual({ ...row("SELECT message,file FROM errors WHERE path='/privacy/error'") }, { message: "ReferenceError", file: "app.js" });
  // Nor in an event property (a downloaded file's name). And a device clock
  // ten minutes fast loses nothing: times move by the batch's own offset.
  const fastClock = Date.now() + 600000;
  const download = { ...privacyBase, occurred_at_ms: fastClock, event_id: randomUUID(), page_id: randomUUID(), type: "event", name: "file_download", path: "/privacy/files", properties: { file: "jane.doe%40example.com.pdf", kind: "pdf" } };
  assert.equal((await fetch(`${originA}/e`, { method: "POST", headers: { origin: originA, "content-type": "text/plain", "user-agent": "Chrome/140" }, body: JSON.stringify({ v: 2, site: publicId, sent_at_ms: fastClock, records: [download] }) })).status, 200);
  const stored = row("SELECT properties_json p,occurred_at_ms o FROM events WHERE event_id=?", download.event_id);
  assert.deepEqual(JSON.parse(stored.p), { file: "[email]", kind: "pdf" });
  assert.ok(Math.abs(stored.o - Date.now()) < 60000, `occurred ${stored.o - Date.now()} ms from now`);
  // A page the site never records keeps no heatmap or form detail, even from
  // a consented batch sent without the tracker.
  const excludedPage = randomUUID();
  const consented = { ...privacyBase, visitor_id: randomUUID(), session_id: randomUUID(), consent_mode: "granted", page_id: excludedPage };
  const excludedRecords = [
    { ...consented, event_id: randomUUID(), type: "page_view", path: "/checkout" },
    { ...consented, event_id: randomUUID(), type: "page_summary", visible_ms: 1000, active_ms: 1000, interaction_count: 1, max_scroll: 0, sections: [], selection_count: 0, copy_count: 0, outbound_clicks: 0, downloads: 0, form_attempts: 0, clicks: [{ el: "body", x: 50, y: 50, n: 1, rage: 0 }], attention: [1000, 0, 0, 0, 0, 0, 0, 0, 0, 0], form_fields: [{ form: "pay", field: "card", ms: 1000 }] },
  ];
  const excludedBatch = await fetch(`${originA}/e`, { method: "POST", headers: { origin: originA, "content-type": "text/plain", "user-agent": "Chrome/140" }, body: JSON.stringify({ v: 2, site: publicId, sent_at_ms: privacyNow, records: excludedRecords }) });
  assert.equal(excludedBatch.status, 200);
  assert.deepEqual({ ...row("SELECT attention_json a FROM page_summaries WHERE page_id=?", excludedPage) }, { a: null });
  assert.deepEqual([row("SELECT count(*) n FROM click_cells WHERE path='/checkout'").n, row("SELECT count(*) n FROM form_fields WHERE path='/checkout'").n], [0, 0]);
  // Nor do the team's own visits: the heatmap's view count leaves them out.
  const teamPage = randomUUID();
  const teamRecords = excludedRecords.map((record) => ({ ...record, internal: true, event_id: randomUUID(), page_id: teamPage, ...(record.type === "page_view" ? { path: "/team-only" } : {}) }));
  assert.equal((await fetch(`${originA}/e`, { method: "POST", headers: { origin: originA, "content-type": "text/plain", "user-agent": "Chrome/140" }, body: JSON.stringify({ v: 2, site: publicId, sent_at_ms: privacyNow, records: teamRecords }) })).status, 200);
  assert.equal(row("SELECT count(*) n FROM click_cells WHERE path='/team-only'").n, 0);

  // Withdrawal ends replay authorization; a new grant gets a new identity.
  const consentContext = await newContext();
  const consentPage = await consentContext.newPage();
  await Promise.all([decision(consentPage), consentPage.goto(`${originA}/home`)]);
  const recordedRequest = consentPage.waitForRequest((request) => new URL(request.url()).pathname === "/r");
  await consentPage.getByRole("dialog", { name: "Analytics consent" }).getByRole("button", { name: "Allow", exact: true }).click();
  const recordedUrl = new URL((await recordedRequest).url());
  const originalVisitor = recordedUrl.searchParams.get("visitor");
  // A second tab shares the recording deadline, even while the visit stays active.
  const session = recordedUrl.searchParams.get("session");
  await t.until(() => replays.prepare("SELECT 1 FROM replays WHERE session_id=?").get(session), "first replay stored");
  const nextTab = await consentContext.newPage();
  const replayNow = Date.now();
  const deadline = replayNow + 60000;
  const replayFixture = t.db("replays.db", {});
  replayFixture.prepare("UPDATE replays SET started_at_ms=? WHERE session_id=?").run(deadline - 30 * 60000, session);
  replayFixture.close();
  await nextTab.clock.setFixedTime(replayNow);
  const uploads = [];
  nextTab.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/r") uploads.push(Number(url.searchParams.get("last")));
  });
  const acceptedReplay = nextTab.waitForResponse((r) => new URL(r.url()).pathname === "/r" && r.status() === 204);
  const [activeView] = await Promise.all([pageViewDecision(nextTab), nextTab.goto(`${originA}/pricing`)]);
  assert.equal((await activeView.json()).replay.expires_at_ms, deadline);
  await acceptedReplay;
  await nextTab.clock.setFixedTime(deadline + 61000);
  await nextTab.locator("#basic").click();
  const [expiredView] = await Promise.all([pageViewDecision(nextTab), nextTab.goto(`${originA}/home`)]);
  assert.equal((await expiredView.json()).replay, undefined, "expired session must not start another replay");
  assert.ok(row("SELECT 1 FROM page_views WHERE session_id=? AND path='/home' AND page_id<>?", session, recordedUrl.searchParams.get("page")));
  await nextTab.close();
  assert.ok(uploads.length && uploads.every((last) => last < deadline), "only events within the recording window leave the tab");
  // The visit continues on the other domain, which keeps the identity there.
  const storedOn = (target, name) => target.evaluate(([site, key]) => localStorage.getItem(`analytico:${site}:${key}`), [publicId, name]);
  await consentPage.locator("#to-other").click();
  await consentPage.waitForURL(`${originB}/welcome`);
  await t.until(async () => (await storedOn(consentPage, "visitor") || "").startsWith(originalVisitor), "identity continued on the other domain");
  // Coming from the site's other domain is no referral: it is the site itself.
  await t.until(() => row("SELECT referrer_host r FROM page_views WHERE path='/welcome' AND visitor_id=?", originalVisitor)?.r === "(self)", "the other domain counted as the site itself");
  await Promise.all([decision(consentPage), consentPage.goto(`${originA}/home`)]);
  const withdrawalDecision = consentPage.waitForResponse((response) => new URL(response.url()).pathname === "/e" && response.request().postData()?.includes('"state":"denied"'));
  await consentPage.evaluate(() => analytico.consent("denied"));
  const withdrawn = await (await withdrawalDecision).json();
  assert.deepEqual([withdrawn.upgrade, withdrawn.drop_state], ["never", "denied"]);
  await t.until(() => row("SELECT consent_state FROM visitors WHERE visitor_id=?", originalVisitor)?.consent_state === "denied", "withdrawal stored");
  await page.goto(`${originA}/shop/people/${originalVisitor}`);
  await page.getByText("Withdrawn", { exact: true }).waitFor();
  recordedUrl.searchParams.set("seq", "99999");
  recordedUrl.searchParams.set("first", String(Date.now()));
  recordedUrl.searchParams.set("last", String(Date.now()));
  const stoppedReplay = await consentContext.request.post(recordedUrl.href, { headers: { origin: originA, "content-type": "text/plain" }, data: "[]" });
  assert.equal(stoppedReplay.status(), 403);
  // The other domain still holds the old identity. Told there that it was
  // withdrawn, it stays declined: a later "grant" (a US address) must not
  // start a new identity.
  const otherDomain = await consentContext.newPage();
  const [staleView] = await Promise.all([pageViewDecision(otherDomain), otherDomain.goto(`${originB}/welcome`)]);
  assert.equal((await staleView.json()).drop_state, "denied");
  await t.until(async () => await storedOn(otherDomain, "consent") === "denied", "withdrawal kept on the other domain");
  const [laterView] = await Promise.all([pageViewDecision(otherDomain), otherDomain.goto(`${originB}/checkout`)]);
  assert.equal((await laterView.json()).upgrade, "grant");
  await delay(500);
  assert.deepEqual([await storedOn(otherDomain, "visitor"), await storedOn(otherDomain, "consent")], [null, "denied"]);
  await otherDomain.close();
  // A consent tool there granting while the page's view (with the old ID)
  // is still on its way never brings that ID back: the tracker grants
  // again under a new one.
  const slowViews = async (target) => target.route("**/e", async (route) => {
    if (route.request().postData()?.includes('"type":"page_view"')) await delay(1500);
    await route.continue();
  });
  const storedId = async (target) => ((await storedOn(target, "visitor")) || "").split(".")[0];
  const regranting = await consentContext.newPage();
  await regranting.goto(`${originB}/welcome`);
  await regranting.evaluate(([site, id]) => { localStorage.setItem(`analytico:${site}:visitor`, `${id}.${Date.now()}`); localStorage.setItem(`analytico:${site}:consent`, "auto"); }, [publicId, originalVisitor]);
  await slowViews(regranting);
  await regranting.goto(`${originB}/checkout`);
  await regranting.evaluate(() => analytico.consent("granted"));
  const regranted = await t.until(async () => { const id = await storedId(regranting); return id && id !== originalVisitor ? id : null; }, "granted again under a new identity");
  assert.equal(await storedOn(regranting, "consent"), "granted");
  await regranting.unroute("**/e");
  await Promise.all([pageViewDecision(regranting), regranting.goto(`${originB}/welcome`)]);
  await t.until(() => row("SELECT count(*) n FROM page_views WHERE visitor_id=?", regranted).n >= 1, "the new identity collects");
  assert.equal(row("SELECT consent_state FROM visitors WHERE visitor_id=?", originalVisitor).consent_state, "denied");
  await regranting.close();
  // A refusal said while the page's view is still on its way finds the
  // visitor once that view is stored.
  const racingContext = await newContext();
  const racing = await racingContext.newPage();
  await Promise.all([decision(racing), racing.goto(`${originA}/home`)]);
  await racing.getByRole("dialog", { name: "Analytics consent" }).getByRole("button", { name: "Allow", exact: true }).click();
  const racer = await t.until(() => storedId(racing), "racing visitor granted");
  await t.until(() => row("SELECT consent_state FROM visitors WHERE visitor_id=?", racer)?.consent_state === "granted", "racing visitor stored");
  await slowViews(racing);
  await racing.goto(`${originA}/home`);
  await racing.evaluate(() => analytico.consent("denied"));
  await t.until(() => row("SELECT consent_state FROM visitors WHERE visitor_id=?", racer)?.consent_state === "denied", "the refusal found the visitor after its view");
  await racingContext.close();
  // A tab left behind defers to a newer choice made in another: withdrawn
  // and granted again there, the old ID's refusal doesn't undo the grant.
  const tabsContext = await newContext();
  const firstTab = await tabsContext.newPage();
  await Promise.all([decision(firstTab), firstTab.goto(`${originA}/spa`)]);
  await firstTab.getByRole("dialog", { name: "Analytics consent" }).getByRole("button", { name: "Allow", exact: true }).click();
  const oldId = await t.until(() => storedId(firstTab), "first tab granted");
  const secondTab = await tabsContext.newPage();
  await Promise.all([decision(secondTab), secondTab.goto(`${originA}/spa`)]);
  await firstTab.evaluate(() => analytico.consent("denied"));
  await t.until(() => row("SELECT consent_state FROM visitors WHERE visitor_id=?", oldId)?.consent_state === "denied", "first tab withdrew");
  await firstTab.evaluate(() => analytico.consent("granted"));
  const newId = await t.until(async () => { const id = await storedId(firstTab); return id && id !== oldId ? id : null; }, "first tab granted again");
  const [staleTab] = await Promise.all([pageViewDecision(secondTab), secondTab.locator("#next").click()]);
  assert.equal((await staleTab.json()).drop_state, "denied");
  await delay(300);
  assert.deepEqual([await storedId(secondTab), await storedOn(secondTab, "consent")], [newId, "granted"]);
  await tabsContext.close();
  await consentPage.evaluate(() => analytico.consent("granted"));
  const newVisitor = await t.until(() => consentPage.evaluate((site) => (localStorage.getItem(`analytico:${site}:visitor`) || "").split(".")[0], publicId), "consent granted again");
  assert.notEqual(newVisitor, originalVisitor);
  await t.until(() => row("SELECT count(*) n FROM page_views WHERE visitor_id=?", newVisitor).n === 1, "new consented page");
  await consentPage.evaluate(() => analytico.forget());
  await t.until(() => !row("SELECT visitor_id FROM visitors WHERE visitor_id=?", newVisitor), "new visitor forgotten");
  // forget() reaches the identity withdrawn earlier on this domain too:
  // erased, and still refused.
  await t.until(() => !row("SELECT visitor_id FROM visitors WHERE visitor_id=?", originalVisitor), "withdrawn visitor forgotten too");
  assert.equal(row("SELECT refused FROM forgotten_visitors WHERE visitor_id=?", originalVisitor).refused, 1);
  await consentContext.close();
  // A tab or domain that still holds the forgotten ID cannot start them again;
  // being erased is not a refusal, so it starts over under the site's policy.
  const staleAt = Date.now();
  const staleRecord = { ...privacyBase, occurred_at_ms: staleAt, consent_mode: "granted", event_id: randomUUID(), type: "page_view", page_id: randomUUID(), path: "/home", visitor_id: newVisitor, session_id: randomUUID() };
  const stale = await fetch(`${originA}/e`, { method: "POST", headers: { origin: originA, "content-type": "text/plain", "user-agent": "Chrome/140" }, body: JSON.stringify({ v: 2, site: publicId, sent_at_ms: staleAt, records: [staleRecord] }) });
  const staleDecision = await stale.json();
  assert.deepEqual([staleDecision.drop, staleDecision.drop_state], [true, undefined]);
  assert.deepEqual([row("SELECT count(*) n FROM page_views WHERE visitor_id=?", newVisitor).n, row("SELECT count(*) n FROM visitors WHERE visitor_id=?", newVisitor).n], [0, 0]);
  // Signed server records cannot attach a withdrawn or forgotten visitor
  // either: the event is kept without the identity, identify links nothing.
  const serverAt = Date.now();
  const serverRecord = { occurred_at_ms: serverAt, tracking_mode: "full", consent_mode: "server", tracker_version: "backend", release_id: "", internal: false };
  const afterWithdrawal = JSON.stringify({ v: 2, site: publicId, sent_at_ms: serverAt, records: [
    { ...serverRecord, event_id: randomUUID(), type: "event", name: "plan_renewed", visitor_id: originalVisitor, user_id: "user-77", properties: {} },
    { ...serverRecord, event_id: randomUUID(), type: "identify", visitor_id: originalVisitor, user_id: "user-77" },
    { ...serverRecord, event_id: randomUUID(), type: "identify", visitor_id: newVisitor, user_id: "user-77" },
  ] });
  assert.equal((await fetch(`http://127.0.0.1:${t.port}/i`, { method: "POST", headers: { "content-type": "application/json", ...t.sign("shop", afterWithdrawal) }, body: afterWithdrawal })).status, 204);
  assert.equal(row("SELECT visitor_id v FROM events WHERE name='plan_renewed'").v, null);
  assert.equal(row("SELECT count(*) n FROM visitor_links WHERE visitor_id IN (?,?)", originalVisitor, newVisitor).n, 0);
  assert.equal(row("SELECT count(*) n FROM visitors WHERE visitor_id IN (?,?)", originalVisitor, newVisitor).n, 0);
  // Erasing someone who had withdrawn keeps the refusal for their other tabs.
  const eraseWithdrawn = JSON.stringify({ v: 2, site: publicId, sent_at_ms: Date.now(), records: [{ ...serverRecord, occurred_at_ms: Date.now(), event_id: randomUUID(), type: "forget", visitor_id: originalVisitor }] });
  assert.equal((await fetch(`http://127.0.0.1:${t.port}/i`, { method: "POST", headers: { "content-type": "application/json", ...t.sign("shop", eraseWithdrawn) }, body: eraseWithdrawn })).status, 204);
  const afterErasure = await fetch(`${originA}/e`, { method: "POST", headers: { origin: originA, "content-type": "text/plain", "user-agent": "Chrome/140" }, body: JSON.stringify({ v: 2, site: publicId, sent_at_ms: Date.now(), records: [{ ...staleRecord, occurred_at_ms: Date.now(), event_id: randomUUID(), page_id: randomUUID(), visitor_id: originalVisitor }] }) });
  assert.equal((await afterErasure.json()).drop_state, "denied");

  // Backups cover the replay database too.
  const backup = join(t.temporary, "backup.db");
  execFileSync(t.app, ["backup", t.data, backup]);
  execFileSync(t.app, ["restore", backup, join(t.temporary, "restored")]);
  assert.match(execFileSync(t.app, ["doctor", "--data", join(t.temporary, "restored")], { encoding: "utf8" }), /replays=\d+/);
  // Retention deletes in short batches: more old rows than one batch, an
  // order with its items and a linked visitor go; recent records stay.
  const oldAt = Date.now() - 200 * 86400000;
  const cutoff = Date.now() - 90 * 86400000;
  const aged = t.db("analytico.db", {});
  const agedView = aged.prepare("INSERT INTO page_views(site_id,event_id,page_id,occurred_at_ms,received_at_ms,received_date,visitor_day_id,tracking_mode,path,tracker_version,consent_mode,internal,country,browser,operating_system,device,traffic_class) VALUES(1,?,?,?,?,?,'0000000000000000','full','/aged','2','pending',0,'NL','chrome','linux','desktop','human_like')");
  aged.exec("BEGIN");
  for (let index = 0; index < 12000; index++) agedView.run(randomUUID(), randomUUID(), oldAt + Math.floor(index / 3), oldAt + Math.floor(index / 3), new Date(oldAt).toISOString().slice(0, 10));
  aged.prepare("INSERT INTO events(site_id,event_id,source,occurred_at_ms,received_at_ms,received_date,tracking_mode,name,tracker_version,consent_mode,internal,properties_json,visitor_id,order_id) VALUES(1,'aged-order','server',?,?,?,'full','purchase','backend','server',0,'{}','aged-visitor','OLD-1')").run(oldAt, oldAt, new Date(oldAt).toISOString().slice(0, 10));
  aged.exec("INSERT INTO event_items(site_id,event_id,position,item_id,name,quantity) VALUES(1,'aged-order',0,'kit','Kit',1),(1,'aged-order',1,'guide','Guide',1)");
  aged.prepare("INSERT INTO visitors(site_id,visitor_id,first_seen_ms,last_seen_ms,first_source,user_hash) VALUES(1,'aged-visitor',?,?,'direct','aged-user')").run(oldAt, oldAt);
  aged.prepare("INSERT INTO visitor_links(site_id,user_hash,visitor_id,linked_at_ms) VALUES(1,'aged-user','aged-visitor',?)").run(oldAt);
  // A withdrawal outlives its visitor's data, and refused IDs stay as long
  // as a browser may hold them (13 months), whatever the data's retention.
  aged.prepare("INSERT INTO visitors(site_id,visitor_id,first_seen_ms,last_seen_ms,first_source,consent_state) VALUES(1,'aged-withdrawn',?,?,'direct','denied')").run(oldAt, oldAt);
  aged.prepare("INSERT INTO forgotten_visitors(site_id,visitor_id,forgotten_at_ms) VALUES(1,'aged-forgotten',?),(1,'expired-forgotten',?)").run(oldAt, Date.now() - 400 * 86400000);
  aged.exec("COMMIT");
  aged.close();
  const kept = row("SELECT (SELECT count(*) FROM page_views WHERE received_at_ms>=?1)+(SELECT count(*) FROM events WHERE received_at_ms>=?1)+(SELECT count(*) FROM visitors WHERE last_seen_ms>=?1) n", cutoff).n;
  await page.goto(`${originA}/settings/retention?keep=90`);
  await page.getByRole("button", { name: "Back up and apply" }).click();
  const pruned = Number(/Removed (\d+) old rows/.exec(await page.locator(".toast", { hasText: "Removed" }).textContent())[1]);
  assert.ok(pruned >= 12000 + 1 + 2 + 2, `removed ${pruned}`);
  assert.deepEqual({ ...row("SELECT (SELECT count(*) FROM page_views WHERE received_at_ms<?1) views,(SELECT count(*) FROM events WHERE received_at_ms<?1) events,(SELECT count(*) FROM event_items WHERE event_id='aged-order') items,(SELECT count(*) FROM visitors WHERE visitor_id='aged-visitor')+(SELECT count(*) FROM visitor_links WHERE visitor_id='aged-visitor') visitors", cutoff) }, { views: 0, events: 0, items: 0, visitors: 0 });
  assert.equal(row("SELECT (SELECT count(*) FROM page_views WHERE received_at_ms>=?1)+(SELECT count(*) FROM events WHERE received_at_ms>=?1)+(SELECT count(*) FROM visitors WHERE last_seen_ms>=?1) n", cutoff).n, kept);
  assert.deepEqual(rows("SELECT visitor_id,refused FROM forgotten_visitors WHERE visitor_id IN ('aged-withdrawn','aged-forgotten','expired-forgotten') ORDER BY 1").map((entry) => ({ ...entry })), [{ visitor_id: "aged-forgotten", refused: 0 }, { visitor_id: "aged-withdrawn", refused: 1 }]);

  return "full mode consent (regional, banner, GPC, decline, withdraw, forget), geography, SPA, errors, ecommerce, identity across devices and domains, heatmaps and overlay, forms, masked replay, people deletion, roles, public links, API, audit, Search Console, GA4 import, Ads and Meta, Slack and webhooks, export (rewritten after deletion), backups, retention in batches";
});
