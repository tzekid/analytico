# MCP usage and implementation plan

Researched 28 November 2026 against the deployed workspace change
`ad483db`. This is a plan, not a claim that the proposed capabilities have
shipped. Repository instructions and product boundaries still apply.

Use the existing remote MCP endpoint as the main analytics interface for
assistants. Improve its compatibility and results, then connect those
results to the web workspace and native apps through report links. Keep
browser control as a separate, optional capability. An additional local
server inside the Mac app is not needed for these workflows.

## What exists and what was verified

| Surface | Current implementation | Evidence and limits |
| --- | --- | --- |
| Remote analytics | `https://analytico.plosca.ru/mcp`, OAuth consent, site restrictions, aggregate reports | The connected Analytico plugin successfully called `list_sites` and `site_overview` against production after deployment. This verifies the existing connection, not a fresh authorization in every client. |
| Report catalog | 22 aggregate-safe catalog reports, plus `list_sites` and `site_overview` | `src/web/catalog.zig`, `src/web/agent.zig`, `src/web/mcp.zig`. Row-level sessions, recent activity, search terms and error details are excluded from this tool allowlist. |
| Installed connection | Four tools available in this conversation: sites, overview, breakdown and time series | The server has a broader catalog. Refresh and inspect the actual connection metadata before assuming every server tool is available in a client. Its supplied visitor-identity guidance also needs alignment with the server's current Full-mode definition. |
| Browser controls | UI SDK report-view primitive: report, period, custom dates, comparison, country and device | `assets/web/report-view.js`; exercised by `tests/controls.mjs` with a registered-tool test adapter. No live browser assistant was used. |
| Native apps | SwiftUI, `/api/v1`, separate native OAuth grants; existing report links and a Visitors Today App Intent | `clients/apple/App/AppModel.swift`, `Packages/AnalyticoKit/Sources/AnalyticoKit/View.swift`, `Intents/SiteIntents.swift`. No Apple source changed in the web overhaul. Device installation was skipped at the owner's request. |
| Existing end-to-end coverage | Browser consent, token exchange, MCP report calls, native API access, and rejection of tokens on the wrong interface | `tests/workspace.mjs` in the full passing ReleaseSafe suite. These use disposable SQLite data and loopback services. |

The current MCP endpoint uses opaque, hashed tokens. Access lasts one hour;
refresh lasts thirty days and rotates. Each call is checked against both the
grant's websites and the person's current access. Path/source disclosure
uses the same settings as the built-in AI. Successful calls are logged with
the arguments and returned analytics. Failed calls do not currently take
that same logging path; documentation should not imply otherwise.

## Four different meanings of integration

MCP connects a host application, through its MCP client, to a server's tools
and data. Tools are callable operations. Resources and prompts are optional
protocol capabilities; their availability does not mean Analytico needs to
implement them. [MCP specification](https://modelcontextprotocol.io/specification/2026-07-28).

| Need | Appropriate interface | Example |
| --- | --- | --- |
| Answer analytics questions in a desktop assistant | Remote MCP | Compare last week's traffic with the previous week, then break down the change by source. |
| Move the report currently open in a browser | WebMCP through UI SDK | Show mobile traffic from Germany for the last thirty days. |
| Open the corresponding screen in the native Mac or iPhone app | Existing `analytico://` report links; App Intents for specific native tasks | Open the same website, report, dates and filters in Analytico. |
| Show an interactive report within an assistant conversation | Optional MCP App UI resource | A compact overview card and chart with an Open report link. |

The built-in Ask feature remains the provider loop in `src/web/agent.zig`,
calling the catalog in-process. A remote assistant runs its own model and
asks the MCP endpoint for report data; the endpoint does not need another
model call or an operator's model API key to answer that tool request.

```mermaid
flowchart LR
    A[Desktop or web assistant] -->|OAuth and MCP| B[Aggregate report catalog]
    C[Analytico native app] -->|Native OAuth and read API| B
    D[Browser assistant] -->|WebMCP actions| E[Open workspace controls]
    E -->|Normal navigation| F[Server-rendered report]
    F --> B
```

WebMCP provides JavaScript tools within a document. It does not turn a page
into a remote MCP endpoint or expose SwiftUI controls. Its specification is
still a Community Group draft, so supported-browser verification remains a
separate release condition. [WebMCP draft](https://webmachinelearning.github.io/webmcp/).

MCP Apps provide HTML interfaces inside a host-controlled iframe, using a
tool plus a UI resource. This could reuse Analytico's design, but it is an
additional presentation surface with its own authorization and lifecycle
checks. [MCP Apps overview](https://modelcontextprotocol.io/extensions/apps/overview).

## Client setup and practical usage

Use `https://analytico.plosca.ru/mcp`, sign in through Analytico, and choose
the websites the connection may read. A native-app token or a normal read
API key is not an MCP credential. Existing account and workspace policies
still determine which client features are available.

**Desktop clients using Codex host configuration.** The official docs
describe shared MCP configuration for desktop, CLI and IDE clients on the
same host, with Streamable HTTP and OAuth. Run setup on the computer where
the client runs; configuring the Linux server does not configure the Mac.
For a direct connection:

```sh
codex mcp add analytico --url https://analytico.plosca.ru/mcp
codex mcp login analytico
codex mcp list
```

Use the client's MCP settings and Authenticate action instead when preferred.
The existing server advertises dynamic registration. Current Codex docs
support that flow and also the newer Client ID Metadata Documents flow.
These commands are setup instructions, not commands executed during this
research. [Official MCP configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=app).

**ChatGPT web and hosted tools.** Current instructions add a custom MCP
server through Plugins, configure authentication, create the plugin, then
install it and select it in a conversation. Changed server metadata requires
refreshing the connection; published plugins have a separate review path.
The existing Analytico connection already demonstrates the basic read
workflow, so first reconcile it with the current catalog instead of creating
a duplicate integration. [Connect and test a plugin](https://developers.openai.com/plugins/deploy/connect-chatgpt).

**Claude Desktop and other Claude surfaces.** Add the HTTPS URL as a custom
remote connector. For the current Analytico implementation, use automatic
registration if the client asks which OAuth identity mechanism to use; the
server does not yet advertise published client metadata support. Claude's
remote connector traffic comes from its cloud infrastructure even when the
desktop app is used. Local desktop extensions are a separate route and are
not necessary for this public HTTPS endpoint. Fresh Claude authorization
still needs an owner-observed check. [Claude custom connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

Useful workflows, all using existing report meanings:

- Start with `list_sites`, then one `site_overview` for a specific period.
- Explain a change using a targeted source/device/page breakdown, followed
  by a time series if timing matters.
- Check a campaign's traffic and economics without treating browser events
  as authoritative orders.
- Compare performance across devices or releases using aggregate reports.
- Return a link to the exact report so the person can inspect the evidence.

A desktop assistant can combine these results with its other authorized
tools. Analytico does not need to gain filesystem, mail or calendar access
to participate. Scheduled summaries should use the existing scheduling
surface or a host's explicitly configured schedule; MCP alone is not a job
scheduler.

## Implementation sequence

### 1. Establish the supported protocol and authorization contract

Analytico advertises `2025-06-18`, `2025-03-26` and `2024-11-05` and handles
`initialize`. The current specification is `2026-07-28`: it introduces
per-request version/capability metadata and `server/discover`. Compatibility
requires explicit behavior, not adding another date to the current array.
Keep the revisions needed by existing consumers and implement the current
request contract on the same endpoint if the target clients use it.
[Versioning and compatibility](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning).

The bounded work is:

- Add the relevant MCP header fields to `Ctx.Head` and parse them explicitly.
  Validate version, method and body/header agreement for the supported
  contract. Return the required HTTP and JSON-RPC errors for unsupported
  versions and methods.
- Validate a supplied MCP `Origin` against the pinned public origin; allow
  the absent Origin used by ordinary non-browser clients. MCP routing
  currently runs before the workspace's general same-origin check.
- Validate the requested OAuth resource and scopes for connector grants.
  The consent form carries `resource` and `scope`, but the authorization and
  token handlers currently do not validate their values. Preserve the
  existing separation of native tokens and MCP tokens.
- Add issuer identification to OAuth responses consistently with discovery.
  Keep refresh rotation, revocation and site checks explicit.
- Support Client ID Metadata Documents when qualifying the current desktop
  flows. Retain dynamic registration while existing connections need it.
  Metadata fetching needs bounded HTTPS retrieval and the specification's
  redirect/address protections, outside the write lock.

These are source-observed boundaries to address, not claims of demonstrated
exploitation. Use ordinary end-to-end regressions after each fix. Do not
exercise malformed authorization sequences against production.

The current transport requires Origin validation and request metadata;
OAuth defines resource/audience checks. Client metadata documents are now
preferred, while dynamic registration remains a compatibility option.
[Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http),
[authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization),
[client registration](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration).

Completion means the real executable passes discovery, consent, refresh,
revocation, website restriction and token-separation journeys for the chosen
contract, followed by a real connection in each target desktop client. The
existing connection alone cannot satisfy that condition.

### 2. Make report results easier to use and cite

Reuse `catalog.Table` and the existing query path. Add `outputSchema` and
`structuredContent` alongside the human-readable text. Include the report
name, site slug, UTC bounds, comparison bounds, metric units, columns/rows
and an HTTPS report URL. Describe visitor-days explicitly. Keep dates and
filters canonical so a report opened from a result reproduces the result's
view. Do not create a second report engine or change metric definitions.

Return native report links where a known screen mapping exists. The Apple
app already accepts report links and parses period, comparison and filters;
first verify instance matching and the full link-to-screen journey on a
Mac/iPhone. An example shape is
`analytico://analytico.plosca.ru/plosca/pages?range=30d`.
HTTPS remains the broadly usable citation link.

Make annotations explicit: reads of this bounded private account are
read-only and not open-world operations. Preserve the existing text output
for installed consumers. Add client-visible explanations for permission and
sharing-policy refusals without returning hidden data. Keep failure logging
bounded and free of credentials or request authorization material.
[Tool results and annotations](https://developers.openai.com/plugins/build/mcp-server).

Completion means one fixture produces matching values through CLI, API,
MCP structured output and the linked workspace view; hidden paths/sources
remain absent from both text and structured results. Extend
`tests/workspace.mjs` and the existing catalog parity journeys.

### 3. Qualify and document the desktop connections

Refresh the installed connection's tool metadata and instructions. List
exact client versions and protocol revisions that were actually exercised.
Use three short owner journeys: authorize one website and read a report;
reconnect after restart/refresh; revoke and confirm access stops. Include
the limited-site and hidden-path cases in the disposable end-to-end suite.

Keep setup in Settings → AI focused on the URL, sign-in and website choice.
Provide concise client-specific instructions and clear connection failures.
No local bridge package, background Mac listener, API-key copying or
additional application runtime is required for remote analytics.

### 4. Qualify browser control separately

Exercise the current six allowlisted report actions with an actual supported
browser assistant. Verify that the resulting URL and rendered report agree,
that navigation unregisters detached controls, and that snapshots never
reveal arbitrary filter values. Retain `tests/controls.mjs` for deterministic
regressions. Passing the adapter test is not proof that a particular browser
assistant supports WebMCP.

If native convenience is wanted, extend the existing App Intents and report
links with a small Open report action. Inspect the current native navigation
and credentials boundaries first. Do not port UI SDK into SwiftUI or expose
debug snapshot/development routes as agent tools.

### 5. Add an embedded report only if the workflow needs it

A useful first MCP App is one overview card: a period label, totals,
comparison, small chart and Open in Analytico link. Reuse the structured
result from step 2, with the same scope and sharing settings. Generate and
embed its static assets offline in the existing executable; do not embed
the entire authenticated workspace or loosen its frame policy.

Qualify it in the chosen hosts, including reload, stale results and denied
access. Text-only hosts must still receive a complete analytical answer.
This is optional presentation work after remote analytics is reliable.

### 6. Add research-specific search only for a demonstrated consumer

Analytico's `search` catalog report means visitor-entered site search terms
and is deliberately excluded from MCP. Do not expose it to satisfy an
unrelated host convention.

For ChatGPT deep research/company knowledge, the documented convention is
an aggregate-document `search`/`fetch` interface with stable IDs and
user-openable citation URLs. If that becomes a requirement, design bounded
virtual report documents and authorize every fetch. It is a separate
meaning from site search and does not require a vector database or a
generic query language. Normal analytics tools do not need this feature.
[Research compatibility](https://developers.openai.com/api/docs/mcp).

## Scope and delivery order

Implement steps 1–3 first: protocol/authentication, structured reports and
links, then verified desktop connections. Step 4 qualifies the browser work
already shipped. Steps 5–6 remain optional until a real use case needs them.
The first useful release needs no new process, storage engine, frontend
framework or write-capable MCP tools.

All work goes directly on `master`. Release code through the existing
ReleaseSafe suite and backup/restore procedure. For future client
qualification, retain only versions, outcome and test names; never save
tokens, browser identity material or authorization request bodies in this
plan or its results.
