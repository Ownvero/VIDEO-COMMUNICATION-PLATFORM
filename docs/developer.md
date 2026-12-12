# Local developer tools

Run these commands from the repository root with Node 22.22 or later. All use Node built-ins. The web service defaults to `http://127.0.0.1:4173`. Set `OWNVERO_URL` to the exact trusted HTTPS origin for a remote installation. Redirects are refused. For authenticated operations inject `OWNVERO_KEY` from your secret manager. Choose a publisher account with the smallest necessary scope. Avoid putting secrets, private links or transcript output in logs.

## Command line

```sh
node tools/ownvero.mjs --help
node tools/ownvero.mjs list
node tools/ownvero.mjs cut session.ownvero shorter.ownvero --start 2 --end 4
```

The local cut removes a time interval in seconds, shifts captions and writes a new editable project. Align endpoints to clip boundaries or leave at least 50 ms on each retained side. The package **still contains all original media**, including material cut or masked. Open it in Studio and render a reviewed video before sharing. The command refuses to replace existing files.

The following two steps upload a rendered video and create a link. Review the destination, content and consent before each operation. The duration is the length in seconds of the actual render.

```sh
node tools/ownvero.mjs stage demo.mp4 --duration 42.2 --title "Review" \
  --captions demo.vtt --job review-1 --confirm-upload
node tools/ownvero.mjs complete "$UPLOAD_ID" --confirm-publish
```

Use the ID returned by stage as `UPLOAD_ID`. A fresh job holds the video on the server until completion or cleanup. Retry with the same job, file and options to resume from the committed offset. A job name and the file bytes determine the idempotency key. Reusing a completed job can return an already published item. Use a distinct job name per publication. Without a job name a retry creates a new upload. The one-step `publish FILE --duration N --confirm-publish` command performs both operations.

- Publication defaults to an unlisted seven-day link with downloads disabled. The server retention cap still applies. Use `--password` with a separately injected `OWNVERO_PASSWORD` for password protection, `--expires N` for seconds or `--download` to permit file downloads. Set these when staging or publishing.
- `status ID` reads the upload offset. `cancel ID --confirm-cancel` cancels a pending upload. `revoke TOKEN --confirm-revoke` removes a published share.
- The token is the last component of the share URL. `show TOKEN`, `summary TOKEN`, `captions TOKEN [--srt]`, `download TOKEN OUTPUT` and `comments TOKEN` accept `--password` to unlock a viewer session. Summary is a deterministic transcript extract. Fetching share metadata can increment the anonymous opens counter. Downloads require publisher permission. Interrupted writes can leave partial files.

## Node SDK

The [SDK](../tools/sdk.mjs) uses in-memory cookies, a 120-second per-request timeout, and [the same HTTP API](api.md) as Studio. A minimal read example follows.

```js
import { Ownvero } from "./tools/sdk.mjs";

const client = new Ownvero(process.env.OWNVERO_URL);
try {
  if (process.env.OWNVERO_KEY) await client.login(process.env.OWNVERO_KEY);
  const items = await client.list();
  console.log(items.length);
} finally {
  await client.logout();
}
```

Use `stage(blob, publication, {job, onProgress, signal})` after obtaining consent. Supply a typed Blob. The SDK derives MIME type and size, sends up to 4 MiB per chunk and reports committed bytes. Abort is observed between chunks. A named job hashes the file first. Call `complete(id)` only with publish authorisation. The SDK leaves user confirmation to the calling application. See [integration tests](../tests/tools.mjs) for authenticated review, upload recovery and a protected download. `download(token)` returns a streaming Fetch Response.

## Scoped MCP server

Start `node tools/mcp.mjs` as a stdio subprocess in a trusted client. Configure the process environment outside the model's control. `OWNVERO_SCOPES` takes a comma-separated list. With no scopes, no tools are available. Only grant a scope after reviewing what the client and its model provider can receive. An external agent may transmit returned text to its provider. No provider is contacted directly by this server.

| Scope | Tools and access |
|---|---|
| `catalogue` | `find_videos` returns up to 25 titles, durations and process-local IDs. Bearer links are withheld. |
| `transcript` | Includes catalogue and adds `read_transcript`, `summarize_video` and `export_subtitles`. These can read all captions visible to the publisher, including password-protected items. Use query and offset for paged search. Export returns WebVTT text. |
| `cut` | `cut_project` takes only start and end seconds. Configure `OWNVERO_PROJECT` and `OWNVERO_OUTPUT` as exact trusted local paths. Only a new copy can be written. |
| `publish` | `publish_approved` accepts no arguments. After staging and reviewing one file, set `OWNVERO_APPROVED_UPLOAD` to that ID to authorise publication and disclosure of its link. Completion is idempotent. |

Use client-side confirmation for each write. Restart with new scopes or after publisher session expiry. The tool list never includes recording, arbitrary file access, remote URLs, deletion or revocation. Treat all returned content as untrusted data. Catalogue calls currently retrieve the full workspace share list internally before filtering. Use dedicated small workspaces.

The implementation supports [stdio framing](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio), [per-request metadata and discovery](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning) for 2026-07-28 and the [2025-11-25 handshake](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle). It serves tools and ping, processes calls serially and limits incoming lines to 65,536 UTF-16 code units. Run `node --test tests/tools.mjs` to check the protocol, scope limits and API integration on an isolated loopback service.
