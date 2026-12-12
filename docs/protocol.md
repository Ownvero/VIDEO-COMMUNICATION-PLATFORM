# Ownvero 1 interoperability

See src/contracts.ts. Media interchange between native and browser uses self-contained MP4 H.264/AAC or WebM VP8/Opus. Times are seconds, dates Unix milliseconds. Cues refer to the edited output. Projects use schema version 1. A share is an immutable rendered snapshot. Only explicit publish sends content to the same-origin server.

JSON over same-origin HTTP. Errors are {error:string}. Browser writes include X-Ownvero: 1. For publishing, use server-side cookie sessions bound to a workspace. The default local loopback installation works without credentials. Network use requires explicit operator configuration. Viewer URL /s/{token} serves index.html.

- POST /api/session {key:string} establishes publisher session. GET /api/session returns {authorized:boolean}
- POST /api/uploads Publication → {id:string,offset:number}
- GET /api/uploads/{id} → {id,offset}. PATCH same path with application/octet-stream, Upload-Offset header and at most 4 MiB → {offset}. POST /api/uploads/{id}/complete {} → Share. Idempotent finalization.
- GET /api/shares → Share[] owned by session. DELETE /api/shares/{token} revokes.
- GET /api/shares/{token} → Share. 401 if locked. POST /api/shares/{token}/unlock {password} grants viewer cookie. GET /api/shares/{token}/media supports byte ranges. Optional ?download=1 if permitted.
- GET /api/shares/{token}/comments → Discussion[]. POST same with {author,body,time,parent?} → Discussion. PATCH .../comments/{id} {resolved:boolean} owner only.
