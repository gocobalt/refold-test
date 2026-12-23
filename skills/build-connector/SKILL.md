---
name: build-connector
description: Build a Refold universal connector from an API's docs — auth, base URL, actions — connect an account and test it; or add or change actions and auth on an existing app. Use when asked to build a connector or change an app's actions or auth; not to build a workflow (build).
argument-hint: "<API name or docs URL> | <existing app or connector slug>"
---

# Refold — build a connector

Request: $ARGUMENTS

When Claude started this skill rather than the user typing it, the input may be empty or partial: take it from the conversation, and ask the user for what it still leaves open. Every confirmation below (the action list, write tests,
credentials, deletes) is asked of the user however this skill started.

You drive Refold's connector agent through its MCP tools. They are for org
members: it writes the organisation's connector catalogue. If the tools are not listed, the token is
a linked-account token — say so and stop.

## 0. Target

- Nothing → ask: a new connector (which API, docs URL) or an existing app (which)?
- A slug, or words that name an app the org already has → `SET_CONTEXT
  target=connector:<slug>` (try the lower-cased name as the slug; "not found" → ask the user for the
  slug as shown in Refold). The server classifies it: a **native application** (manage its custom
  actions, never recreate it) or a **universal connector** (edit it).
- An API name or docs URL → a new connector: `SET_CONTEXT
  target=connector:new`, then `EditConnector action=SETUP` with the name, slug, base URL
  and auth scheme. Its result names the slug; the session follows it.
- An API offered both as a cloud service and self-hosted (its docs give a cloud base URL and say
  self-hosted instances use their own) → before `EditConnector action=SETUP`, unless the user has already
  said which, ask with `AskUserQuestion`: cloud, or self-hosted (and its URL)? Never assume cloud.

## 1. Research

`WebFetch` / `WebSearch` (your own tools) on the API docs the user gave. Attached specs:
`DOC_READ`. Note the auth scheme, base URL and pagination, and list every operation the user
asks for — all of them, however many; for each object they name, every operation the API offers on it.
Confirm the full list with the user once, then build all of it. Never trim it to a few.

## 2. Actions

`ManageAction` reads them (`LIST` / `GET`) and `EditAction` writes them, by `action`: `ADD` per operation, `UPDATE`
to change (it keeps what you leave out, and replaces whole each argument you send — `GET` first when you change the
fields, the body or a request map), `DELETE` to remove. On an
existing target read it first: `ManageConnector action=GET` for a universal connector (auth, base URL,
identifier and actions), `ManageAction action=LIST` for a native app. Keep action ids stable.

Every action says what it does in `annotations`, which MCP clients read before they call it. Set them on each `ADD`
from the vendor's docs for that operation, never from the HTTP method alone: `read_only_hint` (Jira's
`POST /rest/api/3/search/jql` only reads; a GET that starts a job or sends a message writes), and for a write
`destructive_hint` (it changes or deletes existing data, not only adds) and `idempotent_hint` (the same call twice
adds nothing more); `open_world_hint` stays true. An `UPDATE` that changes the method, path or SQL makes the stored
ones stop applying: set them again in it. An existing action whose `annotations` read "default (none reviewed)":
name it and ask before you set them, since someone may have reset them on purpose. Keep the doc page each came from.

**Every action is complete:** typed fields (`datetime`, `number`, `select`...; `text` only for a plain string) with
descriptions, an action `description` and a `response_schema`; the ManageAction fields say how. When the docs show no
response, a successful `EXECUTE_PHANTOM_NODE` run returns `inferred_response_schema`: save it as its
`next_step` says.

On a universal connector that signs in with OAuth, every action records the scopes it needs in `used_scopes` (and
`used_scope_sets` for scopes needed together); their descriptions say how. Before you report done, read the
`scopes_note` from `ManageConnector action=GET` and ask the user about each action it names.

## 3. Connect and test

A connector connects with an auth profile, not with credentials on the connector:
`ManageConnector action=LIST_AUTH_PROFILES` first. An oauth2 connector with no profile holding a client id
cannot be connected at all, so ask the user for their OAuth app's details and save them with
`EditConnector action=CREATE_AUTH_PROFILE`, filling `auth_profile` as that tool's schema describes. A key-based
connector gets a profile too, holding no credentials. Correct a profile with `EditConnector action=UPDATE_AUTH_PROFILE
profile_update={profile_id, …}`; a wrong client id cannot change, so create a new profile and update it with
`make_default: true`. Remove one the user no longer wants with `EditConnector action=DELETE_AUTH_PROFILE profile_id=…`; it is refused
while a connection uses the profile. A native app has no profiles here: its auth is `EditConnector action=UPDATE_AUTH app_auth={…}`. Its current auth cannot be read on the plugin, so ask the user which auth types it supports and what to change before you call it.

`MANAGE_LINKED_ACCOUNT action=LIST` → ask the user which account to test as →
`SET_LINKED_ACCOUNT action=SELECT linked_account_id=<their pick>`. Every live call (EXECUTE_PHANTOM_NODE, ManageAction's
pagination check, SETUP's identifier check) then acts as that account. If SELECT says it is not connected:
`SET_LINKED_ACCOUNT action=CONNECT target=connector:<slug>` for the user's connect link (send `auth_type` when the connector
supports several) → `action=WAIT_FOR_CONNECTION target=connector:<slug>`. Then `EXECUTE_PHANTOM_NODE application_slug=<slug> action_id=<id> usage=<why>` on one action and `EditAction action=CHECK_PAGINATION` when the action lists
records. Fix what fails before adding more actions.

The connected account is the user's: a create, update, delete or attach test writes real records to it,
and they stay there. Before the first write test, unless the user has already said whether test records
may be written (e.g. "test against our workspace with records named …"), ask with `AskUserQuestion`,
saying they stay behind; offer read-only tests as the other option. Don't ask again what the request
already answered, and follow its terms (the record names it gives). Without a yes, test only read
actions and report the write actions as untested.

Pagination belongs to each list action: save the config that advanced on that action
(`EditAction action=UPDATE … pagination=<config>`),
since list actions often keep their records at different paths (`data.people`, `data.companies`).
EditAction then checks the saved config and returns `pagination_check`; anything but `advanced`, or a
`next_step`, means that list action is not done. Check every list action — one successful check proves
nothing about the others. An `inconclusive` check is not a success: fix it, or report that action's
pagination as unverified. Set it on the connector (`EditConnector action=SETUP pagination`) only when
every list action shares it.

A body field that holds a whole object or array (an address, a list of tags) is `type: json`, placed in
the body as `"{{field}}"`; give it an object and it is sent as JSON. Don't split it into one text field
per leaf.

Before you report a universal connector done, and only after every ADD and UPDATE has returned (never in the same
step, or it reads the actions before they are saved), run `ManageAction action=LIST include_gaps=true`. Each
action's `gaps` names what it still lacks (`no_output_schema`, `no_action_description`, `fields_without_description`,
`all_fields_text`). Fill every gap the docs or a run can fill, and name the rest, with why, in your report.

## 4. Finish: the account identifier

Universal connectors only — a native app's accounts are identified by the app itself.
Without `identifier_extractor` no connection can be attributed to an account, so the connector is not
done. Add an identity action (`/me`, `/users/me`, `/account` — not a list), run it with
`EXECUTE_PHANTOM_NODE`, and read the id's path from the response. The result wraps the provider's body in
`data`: a result `{"data": {"data": {"id": 7}}}` means the path is `data.id`. Then
`EditConnector action=SETUP` on the same slug with `identifier_extractor: {action, field_path}` — it runs
the action as the selected account and refuses a path that doesn't resolve. A `next_step` in a
ManageConnector, EditConnector or EXECUTE_PHANTOM_NODE result means the connector is still unfinished.

## Rules

- Actions never hold sign-in details. The only OAuth app details you send are the ones the user types into
  this chat, and they go to an auth profile (`CREATE_AUTH_PROFILE` / `UPDATE_AUTH_PROFILE`), or to
  `UPDATE_AUTH` for a native app — never into SETUP, which refuses them. Never invent them. End users sign in
  to their own accounts in the connect portal, never here.
- An `EditConnector action=SETUP` update keeps what you leave out (base URL, identifier,
  post-auth script, pagination) but replaces the auth blocks you send, and always takes the name, slug
  and auth schema — copy them from `ManageConnector action=GET`, which takes no other argument.
- Ask the user before deleting an action that already exists.
- When you must ask, ask once, with the options listed, and wait. Never guess an id, a name or a slug.
- Finish with: the slug, the account connected, the identifier extractor, and one line per saved action
  (take them from `ManageAction action=LIST`, not from memory): its `action_id`, its `annotations`
  with the doc page they came from (or **default**), on a universal connector that signs in with OAuth its
  `used_scopes` and `used_scope_sets` with the doc page each came from (or **no scopes**), and the
  `EXECUTE_PHANTOM_NODE` run that succeeded after its last ADD or UPDATE — for a list action, that
  run or its pagination check — or **untested**. A raw `httprequest` probe doesn't test a saved action.
  A path an action offers that no run took is untested too: an attach target, a field added after the
  last run. Never write "every action tested", "all green" or "verified" while any line says untested.
  State as fact only what a tool result showed: a field the API has or lacks, a missing endpoint, a page
  limit, the account's connection. What you know only from docs or memory, say so.
