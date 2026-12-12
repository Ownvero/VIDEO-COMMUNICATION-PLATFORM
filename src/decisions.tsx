import { useState } from "react";
import {
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock3,
  History,
  MessageSquareDiff,
  RotateCcw,
  Send,
  XCircle,
} from "lucide-react";
import { Modal, Notice, useEscapeError } from "./ui.tsx";
import { fmt } from "./model.ts";
import { api, href } from "./reviewApi.ts";

type Resolution = "approved" | "changes";
export type Decision = {
  number: number;
  prompt: string;
  requested: number;
} & (
  | { state: "open" }
  | { state: "cancelled"; closed: number }
  | {
      state: Resolution;
      author: string;
      note: string;
      time: number;
      closed: number;
    }
);
export type Status = Decision["state"] | "all";

const statuses = {
  open: ["Awaiting review", Clock3],
  approved: ["Approved", CheckCircle2],
  changes: ["Changes requested", MessageSquareDiff],
  cancelled: ["Cancelled", XCircle],
} as const;

function when(ms: number) {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function Badge({ decision }: { decision: Decision }) {
  const [label, Glyph] = statuses[decision.state];
  return (
    <span className={"decisionBadge " + decision.state}>
      <Glyph />
      {label}
    </span>
  );
}

export function useRequest(previous?: Decision | null, initial = false) {
  const [enabled, enable] = useState(initial);
  const [prompt, change] = useState(
    previous?.prompt ?? "Is this ready to share?",
  );
  const open = previous?.state === "open";
  const action = open
    ? "Cancel the open review"
    : previous
      ? "Request another review"
      : "Request a review";
  return {
    request: enabled ? { requestReview: open ? null : prompt.trim() } : {},
    controls: (
      <div className="requestReview">
        {previous && (
          <div className="roundLabel">
            <Badge decision={previous} /> Round {previous.number}
          </div>
        )}
        {open && <p>{previous.prompt}</p>}
        <label className="check">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => enable(e.target.checked)}
          />
          {action}
        </label>
        {enabled &&
          (open ? (
            <small>
              Viewers can no longer answer this request. Existing comments stay
              visible.
            </small>
          ) : (
            <>
              <label>
                Question for the reviewer
                <textarea
                  required
                  rows={2}
                  maxLength={300}
                  value={prompt}
                  onChange={(e) => change(e.target.value)}
                />
              </label>
              <small>
                Anyone with access can approve or request changes. The first
                response closes this round and is visible on the link. Guest
                names are unverified.
              </small>
            </>
          ))}
      </div>
    ),
  };
}

export function ReviewQueue({
  items,
  filter,
  choose,
}: {
  items: { decision?: Decision | null }[];
  filter: Status;
  choose: (s: Status) => void;
}) {
  if (!items.some((item) => item.decision) && filter === "all") return null;
  const counts = {
    open: 0,
    changes: 0,
    approved: 0,
    cancelled: 0,
    all: items.length,
  };
  for (const item of items) if (item.decision) counts[item.decision.state]++;
  return (
    <div
      className="reviewQueue"
      aria-label="Filter by review status"
      role="group"
    >
      {(["all", "open", "changes", "approved", "cancelled"] as const).map(
        (status) => {
          if (status === "cancelled" && !counts.cancelled && filter !== status)
            return null;
          const label = status === "all" ? "All links" : statuses[status][0];
          return (
            <button
              key={status}
              aria-label={label}
              aria-pressed={filter === status}
              onClick={() => choose(filter === status ? "all" : status)}
            >
              {label}
              <span>{counts[status]}</span>
            </button>
          );
        },
      )}
    </div>
  );
}

function Summary({
  decision: d,
  token,
  jump,
}: {
  decision: Decision;
  token: string;
  jump?: (time: number) => void;
}) {
  return (
    <div className="roundSummary">
      <div className="roundLabel">
        <Badge decision={d} />
        <span>
          Round {d.number} · {when(d.state === "open" ? d.requested : d.closed)}
        </span>
      </div>
      <p className="roundPrompt">{d.prompt}</p>
      {"author" in d && (
        <>
          <div className="reviewerLine">
            <b>{d.author}</b> <span>Guest · unverified</span>
            {jump ? (
              <button className="timeLink" onClick={() => jump(d.time)}>
                <Clock3 />
                {fmt(d.time, true)}
              </button>
            ) : (
              <a
                className="timeLink"
                target="_blank"
                rel="noreferrer"
                href={href(token) + "?t=" + d.time}
              >
                <ArrowUpRight />
                {fmt(d.time, true)}
              </a>
            )}
          </div>
          {!!d.note && <p className="reviewNoteBody">{d.note}</p>}
        </>
      )}
    </div>
  );
}

type Link = { token: string; decision?: Decision | null; revision: number };
type Result = { decision: Decision; revision: number };

export function ManagedDecision({
  link,
  edit,
}: {
  link: Link;
  edit: () => void;
}) {
  const [archive, set] = useState<Decision[]>();
  const { error, run } = useEscapeError();
  const current = link.decision;
  if (!current) return null;
  return (
    <div className="managedDecision">
      <div className="between wrap">
        <Summary decision={current} token={link.token} />
        <button type="button" onClick={edit}>
          {current.state === "open" ? (
            "Manage request"
          ) : (
            <>
              <RotateCcw />
              Request again
            </>
          )}
        </button>
      </div>
      {current.number > 1 && (
        <details
          onToggle={(e) => {
            if (e.currentTarget.open && !archive)
              run(async () =>
                set(
                  await api<Decision[]>("shares/" + link.token + "/decision"),
                ),
              );
          }}
        >
          <summary>
            <History />
            Previous rounds ({current.number - 1})
          </summary>
          <Notice error={error} />
          {archive?.map((d) => (
            <Summary key={d.number} decision={d} token={link.token} />
          ))}
        </details>
      )}
    </div>
  );
}

export function DecisionCard({
  link,
  time,
  jump,
  pause,
  apply,
  refresh,
  guest,
}: {
  link: Link;
  time: number;
  jump: (at: number) => void;
  pause: () => void;
  apply: (update: Result) => void;
  refresh: () => Promise<void>;
  guest: [string, (v: string) => void];
}) {
  const [draft, begin] = useState<{
    state: Resolution;
    time: number;
    revision: number;
    number: number;
    prompt: string;
  }>();
  const [name, author] = guest;
  const [note, write] = useState("");
  const [sending, busy] = useState(false);
  const { error, run, set } = useEscapeError();
  const request = link.decision;
  function choose(state: Resolution) {
    if (!request || request.state !== "open") return;
    pause();
    set("");
    begin({
      state,
      time,
      number: request.number,
      prompt: request.prompt,
      revision: link.revision,
    });
  }
  const changed =
    !!draft && (draft.revision !== link.revision || request?.state !== "open");
  function submit() {
    if (!draft || sending || changed) return;
    run(async () => {
      busy(true);
      try {
        const result = await api<Result>(
          "shares/" + link.token + "/decision",
          "POST",
          {
            state: draft.state,
            number: draft.number,
            revision: draft.revision,
            author: name.trim(),
            note: note.trim(),
            time: draft.time,
          },
        );
        apply(result);
        write("");
        begin(undefined);
      } catch (e) {
        await refresh();
        throw e;
      } finally {
        busy(false);
      }
    });
  }
  const close = () => {
    if (!sending) begin(undefined);
  };
  return (
    <>
      {request && request.state !== "cancelled" && (
        <section className="decisionCard" aria-label="Review request">
          <Summary decision={request} token={link.token} jump={jump} />
          {request.state === "open" && (
            <div className="respond row">
              <button className="primary" onClick={() => choose("approved")}>
                <Check />
                Approve
              </button>
              <button onClick={() => choose("changes")}>Request changes</button>
            </div>
          )}
        </section>
      )}
      {draft && (
        <Modal
          title={
            draft.state === "approved"
              ? "Approve this video"
              : "Request changes"
          }
          close={close}
        >
          <form
            className="stack responseForm"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <div className="roundSummary">
              <div className="roundLabel">
                <Clock3 /> {fmt(draft.time, true)} · Round {draft.number}
              </div>
              <p className="roundPrompt">{draft.prompt}</p>
            </div>
            <label>
              Reviewer name
              <input
                autoFocus
                required
                maxLength={100}
                autoComplete="off"
                value={name}
                onChange={(e) => author(e.target.value)}
              />
            </label>
            <label>
              {draft.state === "approved"
                ? "Approval note (optional)"
                : "What needs to change?"}
              <textarea
                rows={4}
                required={draft.state === "changes"}
                maxLength={2000}
                value={note}
                onChange={(e) => write(e.target.value)}
              />
            </label>
            <small>
              This closes the request. Anyone with access can see your name,
              note and timestamp. Names are unverified. This is informal
              feedback.
            </small>
            {changed ? (
              <p role="alert" className="error">
                This review changed. Close this form to see the latest request.
              </p>
            ) : (
              <Notice error={error} />
            )}
            <div className="row wrap">
              <button
                className="primary"
                disabled={
                  sending ||
                  changed ||
                  !name.trim() ||
                  (draft.state === "changes" && !note.trim())
                }
              >
                <Send />
                {sending
                  ? "Sending…"
                  : draft.state === "approved"
                    ? "Send approval"
                    : "Send change request"}
              </button>
              <button type="button" onClick={close} disabled={sending}>
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
