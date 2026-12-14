# Publishing API v1

Use the [private recording API](rc3-staging.md) for opted-in combined captures. A successful seal has no playback URL. Only an explicit publish followed by the existing upload completion step can create a review link. See [model management](rc3-speech.md) for the optional local speech workflow.

[TypeScript payloads](../src/contracts.ts) and the [wire contract](protocol.md) define the current format. Serve the browser and API from the same origin. Local HTTP is limited to the loopback interface. Network installations use an HTTPS reverse proxy. Browser mutations require `X-Ownvero: 1`. JSON requests use `Content-Type: application/json`. Send cookies with requests. Keep keys, tokens and cookies out of logs. No CORS endpoints exist.

Successful JSON operations normally return HTTP 200. Pending asynchronous finalization returns HTTP 202. Errors return `{"error":"…"}`. Handle 400 for invalid data, 401 for missing access, 403 for denied actions or origin failures, 404 for missing, expired or inaccessible records, 409 for conflicts, 413 for size limits, 415 for unsupported media or content types, 416 for ranges, 429 for rate limits, 503 for saturated password workers and 507 for storage limits. Retry only transient failures. The per-minute limits per socket peer are 12 logins, 15 password attempts, 60 upload starts and 60 discussion writes. Behind a reverse proxy these limits are shared by its users.

## Publisher sessions

| Method and path | Input and result |
| --- | --- |
| GET /api/session | Returns `{authorized,teamAccess}` plus `actor`, `role` and `workspace` when authenticated. |
| POST /api/session | Send `{key}` to establish a 12-hour HttpOnly cookie. Returns current identity. |
| DELETE /api/session | Invalidates the current session. Loopback without configured keys remains open to local users. |
| GET /api/audit | Owner only. Latest 200 workspace events with actor, time, event name and hashed object identifier. |

Roles are configured by the operator. Owners manage their entire workspace. Publishers manage only their own uploads and links. Reviewers can read the workspace directory and participate in reviews. The reviewer role has no upload, publishing, transcription, analytics or moderation rights, even if the same actor previously published content. Viewers use the separate link flow below. Unlisted links are intentionally accessible to anyone who has the token and any required password, including viewers from other workspaces.

## Upload, recover and publish

1. POST `/api/uploads` with a Publication object. The optional `Idempotency-Key` header accepts 12–128 letters, digits, underscores and hyphens. Generate a different random key for each intended upload. Reusing one with matching metadata returns that upload's current cursor while it exists. Keys are scoped to a workspace.
2. Store the returned `{id,offset}` alongside the exact immutable file. PATCH `/api/uploads/{id}` with raw bytes, `Content-Type: application/octet-stream` and `Upload-Offset` equal to the next byte position. Send 1 byte to 4 MiB per request. The server acknowledges `{offset}` after writing the file and committing its cursor. Send the next piece serially.
3. After a timeout, restart or 409, GET `/api/uploads/{id}` to recover `{id,offset}`, then continue from that byte. Never reuse an upload for a re-rendered file. DELETE the same endpoint to cancel a pending upload and release its quota.
4. When offset equals size, POST `{}` to `/api/uploads/{id}/complete`. Repeating finalization returns the same Share and token. Only a complete, validated upload gets a viewer URL at `/s/{token}`. Use `?t=12.5` for a start time in seconds.
5. GET `/api/shares` to list managed, active Share records. DELETE `/api/shares/{token}` to revoke access, remove comments and queue file deletion. This does not remove the local project or any copies already obtained by viewers.

### Integrity and background finalization

Include `Upload-Checksum: sha256 <base64>` with every PATCH. Encode the 32 raw SHA-256 bytes of this part as standard Base64. The header is optional for older clients. The service checks it before advancing the cursor, rejects a mismatch with 400, and reads the staged bytes back to verify recorded part digests before publication. There is a limit of 65,536 checksummed parts per upload. Send 4 MiB chunks except for the last part.

To publish after closing the tab, add `Prefer: respond-async` to the completion request after all bytes have uploaded. The response includes `Preference-Applied` and a same-origin `Location` for the job. Poll GET `/api/uploads/{id}/publication` with the same workspace credentials. Only `published` includes a viewer token. A 202 response acknowledges durable acceptance. It never authorizes playback on its own.

| State | Client action |
| --- | --- |
| `staged` | Resume at `offset` or request completion if all bytes are present. |
| `queued`, `publishing` | Wait and poll again with backoff. Keep the upload ID until the link is confirmed. |
| `retrying` | Observe `attempts` and `retryAt` in Unix milliseconds. The service handles retries across restarts. |
| `failed` | Inspect `reason`. Resolve storage or permission problems and submit a new completion request as an authorized publisher. |
| `published` | Use `token` and respect `expiresAt`. Repeating an authorized completion returns the same link. |

A queued approval is bound to the publisher configuration. Review [operational limits and revocation](operations.md#durable-publication) before rotating credentials or restoring an older database. Video rendering and the transfer of remaining bytes still require a running browser.

### Example publication

```json
{
  "title": "Colour test",
  "mime": "video/webm",
  "size": 582,
  "duration": 0.3,
  "download": false,
  "expiresIn": 3600,
  "cues": [{ "start": 0, "end": 0.2, "text": "Orange" }]
}
```

### Who can watch

Choose **Share → Who can watch** in Studio. In the API set the optional `audience` field on the initial Publication. The audience forms part of the idempotency check. To change it, revoke and publish again. This avoids exposing an existing discussion or a previously circulated URL.

| Audience | Visibility and access |
| --- | --- |
| `unlisted` (default) | Excluded from both directories. Anyone who has the URL and any required password can watch. Supply an optional `password` of 8–256 characters over HTTPS. |
| `team` | Available only when workspace credentials are configured and GET `/api/session` returns `teamAccess: true`. Only members signed into the publishing workspace may view, discuss, react or play media. Other publishers in the workspace gain no management rights. Use a separate key per member. |
| `public` | Anyone can find and watch the video, read its discussion and embed the player. This applies across workspaces on this server. Publish only content cleared for public distribution. |

Public and team publications reject passwords. A team link requires a valid session even when the token is known. Requests without that session return 403 and a different workspace receives 404. Old links stay unlisted. The new tables are additive. A team-only upload also has an unrecognised password format for older servers so after a rollback the server still blocks unauthenticated playback.

From **Shared links**, open **Public library** (`/public`) or **Workspace library** (`/team`). GET `/api/library/public` and GET `/api/library/team` return `{items,next}` ordered by most recent publication. Supply `?offset=` with the returned non-null next value for another 50 items. Each item includes only the title, token, brand, publication time and duration. The team directory requires a workspace session.

**Copy embed code** on a public link gives an iframe for `/embed/{token}`. The script-free native player shows optional captions, a link to the review page and any configured call to action. Expiry and revocation apply on each request. A reverse proxy must preserve the embed route’s CSP and allow framing there only. Keep `X-Frame-Options: DENY` and `frame-ancestors 'none'` on the app and other pages.

### Limits

Omit expiry or send 0 to use server retention. Positive `expiresIn` values count seconds from finalization and respect the server cap. Responses use Unix milliseconds for timestamps. Titles allow 256 characters, cues allow 8,192 characters each, and the complete publication metadata must fit 2 MiB. Accepts up to 20,000 cues, 24 hours and 20 GiB per upload. Use audio or video MP4 or WebM. Verify playback in target browsers before sending a link. Duration and cue content come from the publisher.

## Viewer access and review

Paths below are relative to `/api/shares/{token}`. Treat the token as confidential.

| Method and suffix | Behaviour |
| --- | --- |
| GET (no suffix) | Returns Share metadata. Increments the optional anonymous opens counter, including refreshes and API reads. |
| POST /unlock | Send `{password}` after a 401, then repeat the original GET. Returns `{unlocked:true}` and a link-scoped HttpOnly cookie for a protected link. |
| GET or HEAD /media | 200 for the file or 206 for one byte range. Supports open-ended and suffix ranges. Append `?download=1` for an attachment if enabled. Disabling the button cannot prevent copying a stream. |
| GET or HEAD /captions | WebVTT cues under the same viewer access controls as media. |
| GET /comments | Chronological Discussion records. |
| POST /comments | Send `{author,body,time,parent?}`. Use seconds within the recording. Set parent to a root comment ID for a reply. Returns the comment. Display names are unverified. |
| PATCH /comments/{id} | Send `{resolved:true}` or `{resolved:false}` for a root comment. Requires management permission as well as viewer access. |

Up to 2,000 comments per link, names up to 100 characters and bodies up to 4,000 characters. Comment requests are limited to 32 KiB. Treat comments, cue strings and titles as untrusted text. Render them as text nodes. The server never fetches URLs embedded in content. Access grants expire after 12 hours or a restart. Expiring or revoking a share takes precedence over grants.

For executable client examples see the [HTTP integration tests](../tests/server.mjs). The range response logic follows [MDN's HTTP range guide](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Range_requests).

## Editing a published recording

A Share from GET `/api/shares/{token}` includes `canManage` for the current account and the current browser's `reaction` or null. This response and entries in GET `/api/shares` include `published` in Unix milliseconds, `locked`, `audioOnly`, and the editable fields below. Older publications start at revision 0 with no chapters or message and allow comments.

Send the full settings object to PATCH `/api/shares/{token}` as the original publisher or workspace owner. A viewer password alone grants no management rights.

```json
{
  "revision": 0,
  "title": "Product walkthrough",
  "description": "Please review the last step.",
  "download": false,
  "allowComments": true,
  "chapters": [
    { "time": 0, "title": "Welcome" },
    { "time": 23.5, "title": "Handoff" }
  ]
}
```

The body is limited to 64 KiB. Titles allow 256 characters and descriptions allow 1,500. Supply at most 80 chapters with titles of up to 120 characters and strictly increasing times in seconds from zero to just before the end. The response contains the revised Share. A stale revision returns 409. Reload settings before retrying. Disabling comments preserves existing threads and prevents new comments and replies with 403. A settings update preserves the URL, original media, captions, password and expiry. The audit event is `share.updated`.

In **Edit shared link → Brand and call to action**, set a display name and optional HTTPS button. PATCH accepts `brand` (up to 64 characters) and `action` such as `{"label":"Book a meeting","url":"https://example.org/calendar"}`. Labels allow up to 60 characters and URLs up to 2,048. Usernames and passwords in URLs are rejected. Links open without a referrer. Omitted fields keep existing values. Send an empty brand or a null action to clear them.

## Feedback and aggregate activity

With counting enabled, POST `/api/shares/{token}/event` takes `{"event":"play"}`, `"finish"` or `"click"` under the same viewer controls and a separate limit of 300 events per minute per socket peer. GET `/api/shares` includes publisher-only `playback` totals (`plays`, `finishes`, `clicks`). The review page sends each event at most once per page load at playback start, media end or action click. Reloads, seeks and client-submitted events can affect totals. Embedded playback is excluded. No viewer identifier or additional cookie is used. Set `COUNT_VIEWS=0` to stop counting opens and events. Existing totals remain stored until revocation or expiry cleanup.

POST `/api/shares/{token}/reaction` with `{"reaction":"helpful"}`, `"love"` or `"idea"` as the reaction value. Use `{"reaction":null}` to clear it. Protected links require viewer access. Responses contain the selected reaction. Reactions and discussion writes share a limit of 60 requests per minute. Each recording accepts up to 10,000 reactions.

Choosing a reaction sets a random 30-day HttpOnly SameSite=Strict cookie scoped to this link's API path. The server stores a link-specific hash and one current choice per cookie. Clearing or losing the cookie leaves prior feedback in place. A new browser can submit another choice. The managed list includes `activity` counts for `comments` including replies, `open` unresolved root threads, `helpful`, `love` and `idea`. The `countViews` flag indicates whether metadata reads increment `views`. Counts do not measure unique visitors or viewing time. Revoking the share removes its settings and feedback.

The [review integration tests](../tests/share-review.mjs) cover access controls, updates, persistence and removal.

## Chapters and review requests at publication

A Publication may include `chapters` with the same validation as a link edit, and `requestReview` with a nonempty question of up to 300 characters. These fields are optional and participate in upload idempotency checks. They follow the original upload through resumption. The Studio publishing form starts with both choices off. Previewing chapters and revising the public titles leaves the local guide unchanged. Only `time` and `title` are sent for each chapter. Guide instructions and preview images stay local.

The player shows chapter controls and supports `[` and `]` to jump between chapters. A time link opens the matching frame and chapter. Viewers who need keyboard shortcuts can press `?` in the player.

## Review rounds

A publisher can ask a question such as “Is the handoff clear?” when publishing, or add `requestReview` to a full settings PATCH later. Leaving this field out preserves the current round. Send `null` to cancel an open request. Request again after an answer or cancellation to start a new round. There can be one open round at a time and up to 100 rounds per link. The owner audit lists `review.requested` and `review.cancelled` events for these actions.

GET `/api/shares/{token}` and entries in the managed list include `decision`, initially null. A request has a `number` starting at 1, a `prompt`, a `requested` timestamp in Unix milliseconds and a `state` of `open`, `approved`, `changes` or `cancelled`. Closed rounds include `closed` in Unix milliseconds. An answer also includes the guest's `author`, `note` and playback `time` in seconds.

Any viewer with access can answer an open question by sending a POST to `/api/shares/{token}/decision` with the current round number and link revision.

```json
{
  "number": 1,
  "revision": 0,
  "state": "changes",
  "author": "Sam",
  "time": 12.5,
  "note": "Please show where to save the file."
}
```

The first accepted response closes the request and returns `{decision,revision}`. A stale revision or round returns 409. Review the current state before submitting a new response. A change request needs a note. Use `"state":"approved"` for approval with an optional note. Names allow 100 characters, notes allow 2,000, and the time must be within the recording. An explicit request can be answered even when comments are read-only. Decisions, comments and reactions share the discussion write limit.

**Guest names are self-reported.** These responses are informal feedback. Everyone with link access can see the current answer. GET `/api/shares/{token}/decision` requires publisher management rights and lists earlier rounds, newest first. A new round preserves earlier answers. Revoking the link deletes all rounds. Studio refreshes the visible managed list every 30 seconds and when the tab becomes visible.

## Frame pins and live updates

To add a spatial pin to a new top-level video comment, include `"mark":{"x":0.25,"y":0.6}` alongside its required playback `time`. Both coordinates must be finite numbers between 0 and 1 inclusive. Measure from the top-left of the displayed video image, excluding any bars. Replies and audio-only recordings reject pins. The player pauses for placement and offers arrow keys to adjust the spot, Enter to confirm and Escape to cancel. Selecting the timestamp replays the marked position. Pins remain separate from the downloadable media.

GET `/api/shares/{token}/comments?review=1` returns `{comments,review}`, including current editable link fields, revision and decision, without incrementing the opens counter. The viewer polls every 20 seconds while visible. GET without that query parameter retains its original array response. See the [two-browser review test](../tests/e2e/review.spec.mjs) for the publishing and feedback workflow.

## Local speech

GET `/api/transcription` checks availability. POST accepts local WAV audio for transcription. Both require publisher access and a direct loopback connection. The server limits POST to 12 requests per minute. See [Local speech](transcription.md) for configuration, formats and supported hosts.
