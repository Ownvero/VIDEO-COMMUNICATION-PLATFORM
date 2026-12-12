# Publishing API v1

[TypeScript payloads](../src/contracts.ts) and the [wire contract](protocol.md) define the current format. Serve the browser and API from the same origin. Local HTTP is limited to the loopback interface. Network installations use an HTTPS reverse proxy. Browser mutations require `X-Ownvero: 1`. JSON requests use `Content-Type: application/json`. Send cookies with requests. Keep keys, tokens and cookies out of logs. No CORS endpoints exist.

Successful JSON operations return HTTP 200. Errors return `{"error":"…"}`. Handle 400 for invalid data, 401 for missing access, 403 for denied actions or origin failures, 404 for missing, expired or inaccessible records, 409 for conflicts, 413 for size limits, 415 for unsupported media or content types, 416 for ranges, 429 for rate limits, 503 for saturated password workers and 507 for storage limits. Retry only transient failures. The per-minute limits per socket peer are 12 logins, 15 password attempts, 60 upload starts and 60 discussion writes. Behind a reverse proxy these limits are shared by its users.

## Publisher sessions

| Method and path | Input and result |
| --- | --- |
| GET /api/session | Returns `{authorized}` plus `actor`, `role` and `workspace` when authenticated. |
| POST /api/session | Send `{key}` to establish a 12-hour HttpOnly cookie. Returns current identity. |
| DELETE /api/session | Invalidates the current session. Loopback without configured keys remains open to local users. |
| GET /api/audit | Owner only. Latest 200 workspace events with actor, time, event name and hashed object identifier. |

Roles are configured by the operator. Owners manage their entire workspace. Publishers manage only their own uploads and links. Viewers use the separate link flow below. Unlisted links are intentionally accessible to anyone who has the token and any required password, including viewers from other workspaces.

## Upload, recover and publish

1. POST `/api/uploads` with a Publication object. The optional `Idempotency-Key` header accepts 12–128 letters, digits, underscores and hyphens. Generate a different random key for each intended upload. Reusing one with matching metadata returns that upload's current cursor while it exists. Keys are scoped to a workspace.
2. Store the returned `{id,offset}` alongside the exact immutable file. PATCH `/api/uploads/{id}` with raw bytes, `Content-Type: application/octet-stream` and `Upload-Offset` equal to the next byte position. Send 1 byte to 4 MiB per request. The server acknowledges `{offset}` after writing the file and committing its cursor. Send the next piece serially.
3. After a timeout, restart or 409, GET `/api/uploads/{id}` to recover `{id,offset}`, then continue from that byte. Never reuse an upload for a re-rendered file. DELETE the same endpoint to cancel a pending upload and release its quota.
4. When offset equals size, POST `{}` to `/api/uploads/{id}/complete`. Repeating finalization returns the same Share and token. Only a complete, validated upload gets a viewer URL at `/s/{token}`. Use `?t=12.5` for a start time in seconds.
5. GET `/api/shares` to list managed, active Share records. DELETE `/api/shares/{token}` to revoke access, remove comments and queue file deletion. This does not remove the local project or any copies already obtained by viewers.

An example Publication for the WebM fixture in tests follows.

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

Supply an optional `password` of 8–256 characters over HTTPS. Omitted or empty passwords create unlisted links. Omit expiry or send 0 to use server retention. Positive `expiresIn` values count seconds from finalization and respect the server cap. Responses use Unix milliseconds for timestamps. Titles allow 256 characters, cues allow 8,192 characters each, and the complete publication metadata must fit 2 MiB. Accepts up to 20,000 cues, 24 hours and 20 GiB per upload. Use audio or video MP4 or WebM. Verify playback in target browsers before sending a link. Duration and cue content come from the publisher.

## Viewer access and review

Paths below are relative to `/api/shares/{token}`. Treat the token as confidential.

| Method and suffix | Behaviour |
| --- | --- |
| GET (no suffix) | Returns Share metadata. Increments the optional anonymous opens counter, including refreshes and API reads. |
| POST /unlock | Send `{password}` after a 401, then repeat the original GET. Returns `{unlocked:true}` and a link-scoped HttpOnly cookie for a protected link. |
| GET or HEAD /media | 200 for the file or 206 for one byte range. Supports open-ended and suffix ranges. Append `?download=1` for an attachment if enabled. Disabling the button cannot prevent copying a stream. |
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

## Feedback and aggregate activity

POST `/api/shares/{token}/reaction` with `{"reaction":"helpful"}`, `"love"` or `"idea"` as the reaction value. Use `{"reaction":null}` to clear it. Protected links require viewer access. Responses contain the selected reaction. Reactions and discussion writes share a limit of 60 requests per minute. Each recording accepts up to 10,000 reactions.

Choosing a reaction sets a random 30-day HttpOnly SameSite=Strict cookie scoped to this link's API path. The server stores a link-specific hash and one current choice per cookie. Clearing or losing the cookie leaves prior feedback in place. A new browser can submit another choice. The managed list includes `activity` counts for `comments` including replies, `open` unresolved root threads, `helpful`, `love` and `idea`. The `countViews` flag indicates whether metadata reads increment `views`. Counts do not measure unique visitors or viewing time. Revoking the share removes its settings and feedback.

The [review integration tests](../tests/share-review.mjs) cover access controls, updates, persistence and removal.
