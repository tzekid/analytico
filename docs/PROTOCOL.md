# Collection protocol v2

Routes:

- `GET /t/<variant>.<hash>.js` serves immutable tracker assets: the trackers
  (`lite`, `session`, `full`, each optionally `-rum`), the lazily loaded
  replay recorder (`replay`) and the heatmap overlay (`overlay`).
- `POST /e` accepts browser batches after exact-Origin validation.
- `POST /i` accepts authoritative server batches after signature validation.
- `POST /r` accepts one session replay chunk.
- `POST /h` returns heatmap aggregates for the live overlay.
- `GET /healthz` reports process liveness.
- `GET /readyz` reports current-schema database readiness.

## Batches

Bodies are strict UTF-8 JSON, at most 8 KiB, with no unknown fields. A batch
contains the protocol version (`v`: 2, or 1 for snippets deployed before
v2), site public ID, client send time, and 1-16 closed records. Identifiers
are canonical lowercase UUIDs. Strings, arrays, paths, properties,
timestamps, and monetary values have fixed bounds. Record times first move
by the batch's clock offset (receipt time minus send time), so a device
clock that is off neither reorders nor loses records; the moved times must
lie between 90 days before receipt and five minutes after it. Full URLs and arbitrary
query strings are rejected rather than normalized into storage.

Version 1 allows the record types `page_view`, `page_summary` and `event`
with the fields they had in v1. Version 2 adds:

- `visitor_id` on any record of a Full-mode site, with consent only;
- `page_view`: `search_term`, `search_results`, `click_id` (consented only,
  `gclid:…`, `gbraid:…`, `wbraid:…`, `fbclid:…` or `msclkid:…`) and `link`
  (a cross-domain token);
- `page_summary`: `clicks` (at most 32 cells of element selector, 5% grid
  position inside the element, count and rage clicks), `attention` (visible
  milliseconds per tenth of the page) and `form_fields` for forms explicitly
  marked with `data-analytics-form` (per explicitly labelled or structural
  non-sensitive field: time,
  validation errors, abandoned, submitted; never values), consented only;
- `event`: `order_id`, `items` (at most 32 of `id`, `name`, `category`,
  `price_minor`, `quantity`) and, from `/i` only, `user_id` (kept on Full-mode
  websites; elsewhere the event is stored without it);
- `consent` with `state` (`granted`, `not_required`, `denied`): attaches the
  page view it names to the consented visitor, or records the refusal;
- `error` with `path`, `message`, `file`, `line`, `column`;
- `identify` with `user_id`: links the visitor to the operator's user ID,
  which is stored only as a keyed hash;
- `forget`: erases everything stored about `visitor_id`, or from `/i`,
  everything linked to `user_id`, whatever the site's mode is now.

Semantic event names are canonical identifiers. Flat event properties allow
at most eight keys with string, integer, boolean, or null values; a string
shaped like an email address is stored as `[email]`. Money uses
integer `value_minor` plus three-letter currency.

Each `(site,event_id)` is idempotent. Reusing an event ID with the same
canonical payload is a duplicate and succeeds. Reusing it with different
content is a 409 conflict. A 204 means the whole batch committed: it survives a crash or restart of
the server; a power cut or kernel crash can lose the last moments of
commits (SQLite WAL, `synchronous=NORMAL`).

## Consent in Full mode

The server, not only the tracker, decides whether a Full-mode record may keep
its identity:

- `Sec-GPC: 1` removes `visitor_id` and `session_id` from every record (except
  `forget`) and stores it as Lite with consent `gpc`.
- `consent_mode` `granted` keeps the identity.
- `consent_mode` `not_required` keeps it only when the site's policy does not
  require consent for this visitor (`none`, or `regional` and the visitor's
  country is outside the EU, EEA, UK and Switzerland). Unknown countries are
  asked.
- Any other consent mode with an identity is rejected.
- A `link` token must be valid, unexpired and name the record's visitor and
  session, or the identity is removed.
- A forgotten visitor's ID is refused, so a tab or domain that still holds
  it adds nothing to it: the record is kept without the identity and the
  answer says `drop`, so the tracker starts over under the site's policy.
- A visitor who withdrew stays withdrawn for signed `/i` records too: they
  are stored without `visitor_id`, and an `identify` for them is accepted
  but links nothing. A server `identify` links only a visitor the browser
  established; it never creates or restores one.

For a Full-mode site, a v2 browser batch that commits returns `200` with
JSON instead of `204`:

```json
{"upgrade":"grant|ask|never","drop":true,"banner":{"text":"","privacy_url":""},
 "link":"<token>","domains":["https://other.example"],
 "replay":{"rate":10,"triggers":true,"goals":["purchase"]}}
```

`drop` means the server removed an identity the tracker sent; `banner` is
present when the site shows the built-in banner and the visitor must be
asked; `link`, `domains` and `replay` are present only for consented
visitors.

When a remembered visitor withdraws consent, the server stores that decision
and refuses further replay uploads for the visitor. A dropped identity with
`drop_state: "denied"` keeps the tracker declined rather than starting Full
mode again. Granting consent again starts a new identity: a grant that
names a withdrawn or forgotten ID is answered with `drop`, and the tracker
sends it again under a new ID.

## Server batches

The loopback proxy must replace `X-Forwarded-For` with the immediate client's
validated network address. Browser collection fails closed when this header is
missing or invalid; Analytico never substitutes the loopback address. The
address is used for the place lookup and the site/day pseudonym (keyed with
a random key for that UTC day, replaced the next day and never backed up),
then discarded.

Internal requests include `X-Analytico-Timestamp` (Unix seconds) and
`X-Analytico-Signature` (lowercase hex HMAC-SHA256 of
`timestamp + "." + body`, keyed with the 32 bytes of the site's secret, which
Settings shows as hex). The timestamp must be within five minutes. The server
checks the signature only; the reverse proxy keeps `/i` off the public site
(`deploy/Caddyfile`), so backends reach it over loopback.

## Replay chunks

`POST /r?site=&session=&visitor=&page=&seq=&first=&last=` with a body of at
most 256 KiB: one JSON array of rrweb events, masked in the browser, gzip
compressed (or plain, for the last chunk of a closing page).
The origin must be one of the site's, the site must be in Full mode with
recording on, the request must not carry `Sec-GPC: 1`, and a consented page
view with that session and visitor must exist. A session is capped at 5 MiB
and 30 minutes; chunks past either cap get `413`. Once a session has a
stored recording, `/e` includes its deadline in `replay.expires_at_ms`
(browser time). After the deadline it omits `replay` on subsequent page views,
which still count toward analytics.

## Heatmap overlay

`POST /h?site=&token=&path=&vp=desktop|tablet|phone&days=` (empty body; a POST so
browsers always send `Origin`) returns click
cells, scroll reach in 5% steps and average attention per tenth of the page.
The token comes from the workspace, names the site and expires after two
hours; the response is readable only from the site's own origins.
