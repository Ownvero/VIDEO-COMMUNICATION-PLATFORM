# Ownvero 1 interoperability

See src/contracts.ts. Media interchange between native and browser uses self-contained MP4 H.264/AAC or WebM VP8/Opus. Times are seconds, dates Unix milliseconds. Cues refer to the edited output. Projects use schema version 1. Published video bytes are immutable. Owners can update settings and chapter metadata with a revision check. See [the API](api.md) for review and reaction endpoints. Only explicit publish sends content to the same-origin server.

JSON over same-origin HTTP. Errors are {error:string}. Browser writes include X-Ownvero: 1. For publishing, use server-side cookie sessions bound to a workspace. The default local loopback installation works without credentials. Network use requires explicit operator configuration. Viewer URL /s/{token} serves index.html.

- POST /api/session {key:string} establishes publisher session. GET /api/session returns {authorized:boolean}
- POST /api/uploads Publication → {id:string,offset:number}
- GET /api/uploads/{id} → {id,offset}. PATCH same path with application/octet-stream, Upload-Offset header and at most 4 MiB → {offset}. POST /api/uploads/{id}/complete {} → Share. Idempotent finalization.
- GET /api/shares → Share[] owned by session. DELETE /api/shares/{token} revokes.
- GET /api/shares/{token} → Share. 401 if locked. POST /api/shares/{token}/unlock {password} grants viewer cookie. GET /api/shares/{token}/media supports byte ranges. Optional ?download=1 if permitted.
- GET /api/shares/{token}/comments → Discussion[]. POST same with {author,body,time,parent?} → Discussion. PATCH .../comments/{id} {resolved:boolean} owner only.

## Editable archive

An `.ownvero` file begins with the ASCII bytes OVR1 and an unsigned 32-bit big-endian byte length. The following UTF-8 JSON is a version 1 Project. Each source follows in array order for exactly its declared byte count. The source chunk count describes the original journal. A reader may re-chunk. Imports generate fresh local IDs and remap clip and linked track references.

The optional Source.tracks object maps camera, mic and system to other source IDs. A linked source contains an individual stream. Clip.focus keys hold time in source seconds, magnification from 1× to 4× and horizontal and vertical percentages of available pan. Layout masks use fractions of the unzoomed source. Linked camera coordinates are percentages of free space and size is a percentage of the shorter image dimension. Clip start is inclusive and end is exclusive. Optional Layout.gradient is the second six-digit hex colour for a diagonal background, Layout.border enables a frame stroke and Layout.captionStyle selects Classic, Highlight or Paper. Absent fields preserve the original rendering. Folder membership and archive status are local and reset on import. Retain original media for editing. Never treat an archive as redacted output.
