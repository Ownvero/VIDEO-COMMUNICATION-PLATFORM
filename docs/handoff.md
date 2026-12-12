# Prepare review drafts offline

[The handoff CLI](../tools/handoff.mjs) turns one existing Ownvero viewer link into an editable local file for a chosen destination. It uses Node built-ins only. It never signs in, checks the link, posts a message, creates a ticket or sends email. The files contain the viewer token. Anyone with an unprotected link can watch the recording.

## Example

Place the following JSON in a private local file named `review.json`. The example domain and token are fictional. For a real review, replace them with a link you are authorised to share and check that the timestamp is inside the final video.

```json
{
  "title": "Review the device menu",
  "note": "Does the selected microphone stay visible after the menu closes?",
  "url": "https://review.example.invalid/s/12345678901234567890123456789012",
  "seconds": 72.5
}
```

From the repository root, choose the command for your destination. These examples generate a Markdown page, a GitHub issue request body or an Outlook draft request body.

```sh
node tools/handoff.mjs notion review.md < review.json
node tools/handoff.mjs github issue.json < review.json
node tools/handoff.mjs outlook mail.json < review.json
```

The example points to `?t=72.5` and displays `Watch at 00:01:12.500`. The title and URL are required. A missing note uses a short review request. Supply numeric `seconds` below 86400 with up to three decimal places, or use the viewer URL's existing `?t=` parameter. If both are present they must agree. If neither is supplied, playback starts at zero.

## Choose a format

Use only the extra fields listed for your selected target. Put them beside the title in the same input object. Each extra field is a string. The CLI validates the format locally and cannot confirm that the account, destination or permissions exist.

| Target and output | Extra input | What the draft contains |
| --- | --- | --- |
| `gmail` · `.eml` or `.json` | `from` such as `reviewer@example.invalid` | An unsent MIME message with a [UTF-8 subject](https://www.rfc-editor.org/rfc/rfc2047.html) and plain-text body, or the same message encoded as [Gmail draft JSON](https://developers.google.com/workspace/gmail/api/guides/drafts). Recipients are deliberately omitted. |
| `outlook` · `.json` | None | [Microsoft Graph draft message](https://learn.microsoft.com/en-us/graph/api/user-post-messages?view=graph-rest-1.0) with subject and plain-text body. Add recipients after review. |
| `slack` · `.json` | `channel` such as `C01234567` | [Slack message payload](https://docs.slack.dev/reference/methods/chat.postMessage/) with formatting and link previews disabled. The channel identifier is included. |
| `teams` · `.json` | None | [Teams channel message](https://learn.microsoft.com/en-us/graph/api/channel-post-messages?view=graph-rest-1.0) with a plain-text body. The team and channel belong to the eventual request URL. |
| `notion` · `.md` | None | A page heading, review note and timestamped link for [Text & Markdown import](https://www.notion.com/help/import-data-into-notion). |
| `jira` · `.json` | `project` such as `OWN` and `issueTypeId` such as `10001` | [Jira Cloud v3 issue fields](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/) with an Atlassian Document Format [link mark](https://developer.atlassian.com/cloud/jira/platform/apis/document/marks/link/). Some projects require additional fields. |
| `linear` · `.json` | `teamId` as a UUID | [GraphQL issue creation](https://linear.app/developers/graphql) with a fixed operation and separate variables for the team, title and Markdown description. |
| `github` · `.json` | None | [GitHub issue request body](https://docs.github.com/en/rest/issues/issues#create-an-issue) with title and Markdown body. Choose the repository separately and check its visibility. |

JSON files are request bodies for a separately authorised client. Open them in a local editor to review or copy the content. Uploading a Markdown page to Notion, submitting a request or syncing an email draft transmits the link outside Ownvero. Check the audience, host, access settings and any link preview behaviour first. Send any viewing password separately.

## Limits and checks

- Input is UTF-8 JSON up to 16 KiB on standard input. Use a single-line title up to 180 UTF-16 units and a single-line note up to 1,800. Only HTTPS viewer links of the form `/s/{32-character-token}` are accepted. Credentials, fragments and unrelated query parameters are rejected.
- Keep secrets, identifying details and sensitive logs out of the title and note. The CLI rejects common credential patterns and explicit URLs in these fields. It cannot reliably identify every secret or personal detail.
- The CLI creates a new file with mode 0600 where supported and refuses to overwrite an existing path. Protect the directory with equivalent access controls on other systems. Store both input and output outside shared folders and source control. No API credentials, OAuth connection, webhook, queue or delivery tracking are involved.
- Run `node --test tests/handoff.mjs` for local format, encoding, timestamp, validation and file handling checks. The suite uses fictional links. It never submits payloads to external services.
