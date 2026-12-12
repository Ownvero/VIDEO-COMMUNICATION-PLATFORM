# Ownvero 0.3.0 interoperability

Project and publishing formats remain at version 1. See [the project types](../src/contracts.ts) for the base fields and [the API](api.md) for optional review fields, authentication, limits and examples. Use seconds for media time and Unix milliseconds for dates.

A self-contained H.264/AAC MP4 is the preferred movie interchange between Mac and browser Studio. Browser Studio also supports compatible WebM recordings. Offline Mac rendering accepts compatible MP4 or MOV video and MP3, M4A or WAV audio. Projects with WebM or linked tracks need the web editor for movie export.

## Editable archive

An `.ownvero` file starts with ASCII `OVR1` and an unsigned 32-bit big-endian byte length. That many bytes of UTF-8 JSON describe a version 1 Project. Studio accepts a header up to 8,000,000 bytes, up to 100 sources and up to 10,000 clips. Each original source follows in array order for exactly its declared byte count. The chunk count describes the original journal. Readers can rechunk the data. Studio assigns fresh IDs, remaps clip and linked track references and resets folder membership and archive status on import.

| Field | Meaning |
| --- | --- |
| `Source.tracks` | Optional camera, mic and system references to individual source IDs. |
| `Clip.start`, `Clip.end` | Inclusive start and exclusive end on the source clock. `Clip.focus` keys also use source seconds, with 1× to 4× magnification and horizontal and vertical percentages of available pan. |
| `Layout.masks`, `Layout.mix` | Masks use fractions of the unzoomed source. Camera position uses percentages of free space. Camera size uses a percentage of the shorter image dimension. |
| `Layout.gradient`, `Layout.border`, `Layout.captionStyle` | Optional second six-digit hex colour for a diagonal background, frame stroke and Classic, Highlight or Paper caption styling. |
| `Layout.fade` | Optional audio fade at both ends of the edit, in seconds from 0 to 2. Each fade is capped at half the edited duration. Omission gives no fade. |
| `Edit.cues`, `Edit.chapters` | Times use the edited timeline. Chapters are optional. Up to 80 entries have strictly increasing `time` values from zero to before the end and nonempty `title` values of up to 120 characters. A point on a split belongs to the right clip. |

A guide step can also carry `detail` of up to 1,500 characters, `still` as a seconds offset from 0 to 86,400 relative to the step start, `omitImage` as a boolean and `pin` as fractional `x` and `y` coordinates from the top left of the rendered image. Studio limits the sample to the step. Guide pins and published comment pins are separate records.

Treat editable files as sensitive. They contain original media, including trimmed or masked content, notes and local guide data. Older editors may discard optional fields when saving. Keep a copy before exchanging projects across versions.

## Publishing and review

Use same-origin JSON requests with `X-Ownvero: 1` on browser writes. Errors return `{"error":"…"}`. The default loopback deployment allows local access without keys. Network use requires operator configuration.

1. POST `/api/session` with a key when required. GET the same path to check the publisher session and workspace.
2. POST `/api/uploads` with a Publication. Optional `chapters` contain only time and title. Optional `requestReview` asks a question. Studio sends neither by default. A response gives an upload ID and byte offset.
3. PATCH `/api/uploads/{id}` with `application/octet-stream`, the current `Upload-Offset` and up to 4 MiB. GET the same path to recover the committed offset. POST `{}` to `/api/uploads/{id}/complete` for idempotent finalization.
4. Open `/s/{token}?t=12.5` to start at a timestamp. GET `/api/shares/{token}` for metadata. For a locked link, POST a password to its `/unlock` endpoint before retrying. The `/media` endpoint supports byte ranges and optional `?download=1` when enabled.
5. GET or POST `/comments` under the share. Send `author`, `body` and `time`, plus a root comment ID as `parent` for a reply. A root video comment can include a normalized `mark`. Managing publishers can resolve or reopen threads. POST `/decision` with the current round and revision to answer a request. The first accepted answer closes the round. Guest names are unverified. Anonymous reactions use `/reaction` and a link-specific cookie.
6. GET `/api/shares` for managed links. PATCH the individual share with its revision to edit settings or request a new round. A 409 requires checking current state. Published media bytes stay fixed. DELETE the share to revoke access and remove its discussions and reviews.

[Local caption generation](transcription.md#loopback-api) is a separate, explicit action. It sends the edited audio mix to a configured loopback service without creating a publication.
