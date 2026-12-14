import { publishStaged, forgetLive, stagingHeaders } from "./liveUpload.ts";
import "./review.css";
import {
  Maximize,
  Minimize,
  Play,
  Pause,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  PictureInPicture2,
  Captions,
  PanelRightOpen,
  PanelRightClose,
  Keyboard,
  PencilLine,
  Plus,
  X,
  Heart,
  ThumbsUp,
  Lightbulb,
  Search,
  RefreshCw,
  Clock3,
  MessagesSquare,
  Eye,
  CheckCircle2,
  CornerDownRight,
  CheckCheck,
  MessageSquareText,
  Reply,
  Music2,
  Undo2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Download,
  Link2,
  Lock,
  Send,
  Trash2,
  Unlock,
} from "lucide-react";
import { duration, fmt, subtitles } from "./model.ts";
import {
  playable,
  stageUpload,
  get,
  removeUpload,
  uploadPart,
  type UploadFile,
} from "./store.ts";
import { original, render } from "./render.ts";
import { defaultPreset, exportMovie } from "./exporter.ts";
import { removeExport } from "./sink.ts";
import type { Project, Publication, Share } from "./contracts.ts";
import {
  Modal,
  Icon,
  Logo,
  Theme,
  CopyText,
  Notice,
  useEscapeError,
} from "./ui.tsx";
import { api, HttpError, href } from "./reviewApi.ts";
import {
  useRequest,
  ReviewQueue,
  ManagedDecision,
  DecisionCard,
  type Decision,
  type Status,
} from "./decisions.tsx";
import {
  PinLayer,
  chapterSkip,
  ChapterBar,
  type Mark,
} from "./reviewPlayer.tsx";
import type { Annotated as Discussion } from "./reviewPlayer.tsx";
import { MapPin } from "lucide-react";
const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
type Audience = NonNullable<Publication["audience"]>;
const audiences = {
  unlisted: "Unlisted",
  public: "Public",
  team: "Workspace only",
};
function Gate({
  children,
  onTeam,
  onBackground,
  viewing = false,
}: {
  children: React.ReactNode;
  onTeam?: (enabled: boolean) => void;
  onBackground?: (enabled: boolean) => void;
  viewing?: boolean;
}) {
  const { error, run } = useEscapeError();
  const [key, set] = useState(""),
    [authorized, allow] = useState<boolean>(),
    [reviewer, restrict] = useState(false);
  const status = async () => {
    const session = await api<{
      authorized: boolean;
      teamAccess: boolean;
      backgroundPublishing?: boolean;
      role?: string;
    }>("session");
    onTeam?.(session.teamAccess);
    onBackground?.(!!session.backgroundPublishing);
    restrict(session.role === "reviewer");
    allow(session.authorized);
  };
  useEffect(() => {
    run(status);
  }, []);
  if (authorized && reviewer && !viewing)
    return (
      <div className="stack">
        <strong>Reviewer access</strong>
        <p>
          You can watch and discuss workspace videos. To publish, sign in with a
          publishing key.
        </p>
        <div className="row wrap">
          <a className="button" href="/team" target="_blank" rel="noreferrer">
            Workspace library <ArrowUpRight />
          </a>
          <button
            onClick={() =>
              run(async () => {
                await api("session", "DELETE");
                await status();
              })
            }
          >
            Sign out of workspace
          </button>
        </div>
        <Notice error={error} />
      </div>
    );
  if (authorized) return children;
  return (
    <div className="stack">
      <Notice error={error} />
      {authorized === false ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              await api("session", "POST", { key });
              set("");
              await status();
            });
          }}
        >
          <label>
            {viewing ? "Workspace key" : "Publishing key"}
            <input
              type="password"
              autoComplete="current-password"
              required
              value={key}
              onChange={(e) => set(e.target.value)}
            />
          </label>
          <button className="primary">
            <Unlock />
            Sign in to workspace
          </button>
        </form>
      ) : error ? (
        <button onClick={() => run(status)}>Reconnect</button>
      ) : (
        <p>Connecting to the share server…</p>
      )}
    </div>
  );
}
type Upload = {
  id: string;
  file: UploadFile;
  title: string;
  updated: number;
  audience?: Audience;
  revision?: string;
  background?: boolean;
};
class PublicationError extends Error {}
type PublicationState =
  | { state: "published"; token: string }
  | { state: "queued" | "publishing" | "retrying" | "staged" }
  | { state: "failed"; reason: string };

// Once accepted, the server owns publication even if this tab closes.
// Checking an older job must never enqueue it, even after an edit.
async function watchPublication(
  job: Upload,
  signal: AbortSignal,
  status: (message: string) => void,
  submit: boolean,
) {
  const path = "uploads/" + job.id;
  let state = submit
    ? await api<PublicationState>(
        path + "/complete",
        "POST",
        {},
        signal,
        undefined,
        true,
      )
    : await api<PublicationState>(
        path + "/publication",
        "GET",
        undefined,
        signal,
      );
  while (state.state !== "published") {
    if (state.state === "failed")
      throw new PublicationError(
        "Publication stopped (" +
          state.reason +
          "). Check the server and your access before retrying.",
      );
    if (state.state === "staged")
      throw Error("This upload has not been queued. Resume it to publish.");
    status(
      state.state === "retrying"
        ? "The server will retry automatically."
        : "Your video is queued. You can close this tab.",
    );
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(
        () => {
          signal.removeEventListener("abort", cancel);
          resolve();
        },
        state.state === "retrying" ? 4000 : 1200,
      );
      if (signal.aborted) cancel();
      else signal.addEventListener("abort", cancel, { once: true });
    });
    state = await api<PublicationState>(
      path + "/publication",
      "GET",
      undefined,
      signal,
    );
  }
  return state;
}

async function send(
  p: Project,
  job: Upload,
  progress: (v: number) => void,
  signal: AbortSignal,
  finalize: () => void,
  status: (message: string) => void,
) {
  const url = "uploads/" + job.id;
  let submitted = false;
  for (let attempt = 0; ;) {
    try {
      let { offset } = await api<{ offset: number }>(
        url,
        "GET",
        undefined,
        signal,
      );
      while (offset < job.file.size) {
        progress(offset / job.file.size);
        const part = await uploadPart(p.id, job, offset);
        const result = await api<{ offset: number }>(
          url,
          "PATCH",
          part,
          signal,
          offset,
        );
        if (result.offset !== offset + part.size)
          throw Error("Upload position changed.");
        offset = result.offset;
        attempt = 0;
      }
      finalize();
      const link = job.background
        ? await watchPublication(
            job,
            signal,
            (message) => {
              submitted = true;
              status(message);
            },
            !submitted,
          )
        : await api<Share>(url + "/complete", "POST", {}, signal);
      await removeUpload(p.id, job.id);
      return link;
    } catch (e) {
      if (
        signal.aborted ||
        e instanceof PublicationError ||
        attempt++ >= 3 ||
        (e instanceof HttpError && e.status < 500 && e.status !== 409)
      )
        throw e;
      if (!navigator.onLine)
        await new Promise<void>((resolve, reject) => {
          const online = () => {
            signal.removeEventListener("abort", abort);
            resolve();
          };
          const abort = () => {
            window.removeEventListener("online", online);
            reject(signal.reason);
          };
          window.addEventListener("online", online, { once: true });
          signal.addEventListener("abort", abort, { once: true });
          if (signal.aborted) abort();
          else if (navigator.onLine) online();
        });
      else
        await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** attempt));
    }
  }
}
export function Publish({ p, close }: { p: Project; close: () => void }) {
  const [team, enableTeam] = useState(false);
  const [canQueue, enableQueue] = useState(false);
  const [background, enableBackground] = useState(false);
  const [publication, report] = useState("");
  const [audience, chooseAudience] = useState<Audience>("unlisted");
  const [password, protect] = useState(""),
    [expiry, expire] = useState(0),
    [download, enable] = useState(false),
    [captions, include] = useState(false);
  const review = useRequest();
  const [withChapters, shareChapters] = useState(false);
  // Project guide details are private. Select fields explicitly instead of
  // spreading the local chapter objects into publication metadata.
  const [chapters, preview] = useState(() =>
    (p.edit.chapters ?? [])
      .map(({ time, title }) => ({ time, title }))
      .sort((a, b) => a.time - b.time),
  );
  const [link, success] = useState<Pick<Share, "token">>(),
    [pending, queue] = useState<Upload>(),
    [stage, setStage] = useState(""),
    [percent, progress] = useState(0);
  const controller = useRef<AbortController | null>(null);
  const [checked, check] = useState(false);
  const { error, run } = useEscapeError();
  useEffect(() => {
    run(async () => {
      queue(await get<Upload>("uploads", p.id));
      check(true);
    });
    return () => controller.current?.abort();
  }, []);
  function checkPublication(job: Upload) {
    const { signal } = (controller.current = new AbortController());
    run(async () => {
      try {
        report("Checking the server…");
        setStage("Publishing");
        progress(1);
        const link = await watchPublication(job, signal, report, false);
        await removeUpload(p.id, job.id);
        success(link);
        forgetLive(p.sources.map((s) => s.id));
        queue(undefined);
      } finally {
        setStage("");
      }
    });
  }
  function publish() {
    const { signal } = (controller.current = new AbortController());
    run(async () => {
      let temporary: string | undefined;
      try {
        progress(0);
        report("");
        let job = pending;
        if (!job) {
          if (review.request.requestReview === "")
            throw Error("Enter a question for the reviewer.");
          if (withChapters && chapters.some((c) => !c.title.trim()))
            throw Error("Give each shared chapter a title.");
          setStage("Preparing video");
          let file: Blob;
          if (original(p)) file = await playable(p.sources[0]);
          else if (
            globalThis.MediaRecorder?.isTypeSupported("video/webm") ||
            globalThis.MediaRecorder?.isTypeSupported("video/mp4")
          ) {
            file = await render(
              p,
              MediaRecorder.isTypeSupported("video/webm") ? "WebM" : "MP4",
              signal,
              progress,
            );
          } else {
            // Some WebKit builds expose WebCodecs without MediaRecorder.
            // Verify the rendered cut before uploading. Never share the
            // original as a fallback or silently omit the soundtrack.
            temporary = crypto.randomUUID();
            const result = await exportMovie(p, defaultPreset, {
              name: temporary,
              signal,
              progress,
              allowSilent: () => false,
            });
            file = result.blob;
          }
          const meta: Publication & {
            chapters?: Chapter[];
            requestReview?: string | null;
          } = {
            audience,
            ...review.request,
            ...(withChapters ? { chapters } : {}),
            title: p.title,
            mime: file.type,
            size: file.size,
            duration: duration(p.edit.clips),
            password,
            expiresIn: expiry,
            download,
            cues: captions ? p.edit.cues : [],
          };
          const owner = await stagingHeaders(p.sources);
          const adopted = original(p)
            ? await publishStaged(p.sources[0], file, meta, signal)
            : null;
          const { id } =
            adopted ??
            (await api<{ id: string }>(
              "uploads",
              "POST",
              meta,
              signal,
              undefined,
              false,
              owner,
            ));
          job = {
            id,
            file,
            title: p.title,
            updated: p.updated,
            revision: p.revision,
            audience,
            background: canQueue && background,
          };
          try {
            await stageUpload(p.id, { ...job, file }, signal);
          } catch (e) {
            await api("uploads/" + id, "DELETE").catch(() => {});
            throw e;
          }
          if (temporary) {
            // Read the committed upload copy before releasing the temp file.
            const stored = await get<Upload>("uploads", p.id);
            if (stored?.id !== id)
              throw Error(
                "Upload changed in another tab. Reopen Share to check the latest status.",
              );
            job = stored;
          }
          queue(job);
        }
        progress(0);
        setStage("Uploading");
        success(
          await send(
            p,
            job,
            progress,
            signal,
            () => {
              progress(1);
              setStage("Publishing");
            },
            report,
          ),
        );
        forgetLive(p.sources.map((s) => s.id));
        queue(undefined);
      } finally {
        if (temporary) await removeExport(temporary);
        setStage("");
      }
    });
  }
  const cancel = () => {
    controller.current?.abort();
    close();
  };
  return (
    <Modal title={link ? "Link ready" : "Share video"} close={cancel}>
      <Gate onTeam={enableTeam} onBackground={enableQueue}>
        <div className="stack">
          {local && (
            <p className="hint">
              This server is local. Links work on this device only. Use an HTTPS
              host to reach other people.
            </p>
          )}
          <Notice error={error} />
          {!checked ? (
            <small>Checking previous uploads…</small>
          ) : link ? (
            <>
              <input
                aria-label="Share URL"
                readOnly
                value={href(link.token)}
                onClick={(e) => e.currentTarget.select()}
              />
              <div className="row">
                <CopyText value={href(link.token)} />
                <a
                  className="button primary"
                  target="_blank"
                  rel="noreferrer"
                  href={href(link.token)}
                >
                  Open link
                  <ArrowUpRight />
                </a>
              </div>
            </>
          ) : stage ? (
            <>
              <strong>
                {stage} · {Math.round(percent * 100)}%
              </strong>
              <progress value={percent} max={1} />
              {stage === "Publishing" ? (
                <>
                  <p role="status">
                    {publication ||
                      "The server is finalising your video. Closing this window may still publish the link. Check Shared links before retrying."}
                  </p>
                  <button onClick={cancel}>Close and check later</button>
                </>
              ) : (
                <>
                  <p>Keep this tab visible until complete.</p>
                  <button onClick={cancel}>Stop and close</button>
                </>
              )}
            </>
          ) : pending ? (
            <>
              <p>
                Resume the previous upload of “{pending.title}” with its
                original edits and access settings (
                {audiences[pending.audience ?? "unlisted"]}).
              </p>
              {pending.background && (
                <button onClick={() => checkPublication(pending)}>
                  Check publication
                </button>
              )}
              {!(pending.file instanceof Blob) && !pending.file.ready ? (
                <p className="hint">
                  The local upload copy is incomplete. Discard it and publish
                  again.
                </p>
              ) : pending.updated !== p.updated ||
                (pending.revision && pending.revision !== p.revision) ? (
                <p className="hint">
                  Your project has changed. Discard the previous upload to
                  publish your latest edit safely.
                </p>
              ) : (
                <button className="primary" onClick={publish}>
                  Resume upload
                </button>
              )}
              <button
                onClick={() =>
                  run(async () => {
                    if (
                      !confirm(
                        "Discard the unfinished upload? Your local edit will stay.",
                      )
                    )
                      return;
                    try {
                      await api("uploads/" + pending.id, "DELETE");
                    } catch (e) {
                      if (e instanceof HttpError && e.status === 409)
                        throw Error(
                          "The server is busy or this video has already published. Check Shared links and resume to retrieve a completed link.",
                        );
                      if (!(e instanceof HttpError && e.status === 404))
                        throw e;
                    }
                    await removeUpload(p.id, pending.id);
                    queue(undefined);
                  })
                }
              >
                Discard upload
              </button>
            </>
          ) : (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                publish();
              }}
            >
              <p>
                Publish{" "}
                {original(p)
                  ? "the original file, including embedded metadata"
                  : "a rendered copy of your edit"}{" "}
                to <b>{location.host}</b>.
              </p>
              <label>
                Who can watch
                <select
                  value={audience}
                  onChange={(e) => chooseAudience(e.target.value as Audience)}
                >
                  <option value="unlisted">
                    Unlisted · Anyone with the link
                  </option>
                  {team && (
                    <option disabled={!!password} value="team">
                      Private · Workspace only
                    </option>
                  )}
                  <option disabled={!!password} value="public">
                    Public · Listed and embeddable
                  </option>
                </select>
              </label>
              <small>
                {audience === "public"
                  ? "Anyone can find this video in the public library, embed it and read comments."
                  : audience === "team"
                    ? "Only signed-in members of this workspace can find this video, watch and comment."
                    : password
                      ? "Viewers need the link and password. Clear the password to change the audience."
                      : "Anyone with the link can watch and comment. The video stays out of shared directories."}
              </small>
              {audience === "unlisted" && (
                <label>
                  <span>
                    <Lock /> Password (optional)
                  </span>
                  <input
                    placeholder="At least 8 characters"
                    autoComplete="new-password"
                    type="password"
                    minLength={8}
                    maxLength={256}
                    value={password}
                    onChange={(e) => protect(e.target.value)}
                  />
                </label>
              )}
              <label>
                Link expires
                <select
                  value={expiry}
                  onChange={(e) => expire(+e.target.value)}
                >
                  <option value="0">Server default</option>
                  <option value="3600">In 1 hour</option>
                  <option value="86400">In 1 day</option>
                  <option value="604800">In 7 days</option>
                  <option value="2592000">In 30 days</option>
                </select>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={download}
                  onChange={(e) => enable(e.target.checked)}
                />
                Show download button
              </label>
              {!!p.edit.cues.length && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={captions}
                    onChange={(e) => include(e.target.checked)}
                  />
                  Include searchable transcript
                </label>
              )}
              {!!chapters.length && (
                <div className="chapterInclusion">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={withChapters}
                      onChange={(e) => shareChapters(e.target.checked)}
                    />
                    Include chapter titles and times ({chapters.length})
                  </label>
                  {withChapters && (
                    <>
                      <div className="publishChapters">
                        {chapters.map((c, i) => (
                          <div className="row" key={c.time}>
                            <time>{fmt(c.time, true)}</time>
                            <input
                              required
                              maxLength={120}
                              aria-label={"Shared chapter " + (i + 1)}
                              value={c.title}
                              onChange={(e) =>
                                preview(
                                  chapters.map((row, j) =>
                                    j === i
                                      ? { time: c.time, title: e.target.value }
                                      : row,
                                  ),
                                )
                              }
                            />
                          </div>
                        ))}
                      </div>
                      <small>
                        These titles appear on the link. Your private guide text
                        stays on this device.
                      </small>
                    </>
                  )}
                </div>
              )}
              {review.controls}
              {canQueue && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={background}
                    onChange={(e) => enableBackground(e.target.checked)}
                  />
                  Let the server finish publishing in the background
                </label>
              )}
              {background && canQueue && (
                <small>
                  Keep this tab open until the upload is queued. The server can
                  retry after a restart. Find the link in Shared links.
                </small>
              )}
              <button className="primary">
                <Link2 />
                Publish link
              </button>
            </form>
          )}
        </div>
      </Gate>
    </Modal>
  );
}
export function Links() {
  const [team, enableTeam] = useState(false);
  return (
    <Gate onTeam={enableTeam}>
      <nav aria-label="Video directories" className="row wrap directoryNav">
        <a className="button" href="/public" target="_blank" rel="noreferrer">
          Public library <ArrowUpRight />
        </a>
        {team && (
          <a className="button" href="/team" target="_blank" rel="noreferrer">
            Workspace library <ArrowUpRight />
          </a>
        )}
      </nav>
      <LinkList team={team} />
    </Gate>
  );
}

type Chapter = { time: number; title: string };
const responses = [
  ["helpful", "Helpful", ThumbsUp],
  ["love", "Love it", Heart],
  ["idea", "Inspiring", Lightbulb],
] as const;
type ResponseKind = (typeof responses)[number][0];
type Review = Share & {
  audience: Audience;
  brand: string;
  action: { label: string; url: string } | null;
  countViews?: boolean;
  decision: Decision | null;
  revision: number;
  description: string;
  allowComments: boolean;
  chapters: Chapter[];
  locked: boolean;
  published: number;
  canManage?: boolean;
  reaction?: ResponseKind | null;
  audioOnly: boolean;
};
type Managed = Review & {
  playback: { plays: number; finishes: number; clicks: number } | null;
  activity: Record<ResponseKind | "comments" | "open", number>;
  countViews: boolean;
};
const date = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
const timestamp = (v: number) =>
  fmt(Math.round(v * 1000) / 1000) +
  "." +
  String(Math.round(v * 1000) % 1000)
    .padStart(3, "0")
    .replace(/0+$/, "")
    .padEnd(1, "0");

function parseTime(text: string) {
  if (!/^(?:\d+:){0,2}\d+(?:\.\d{1,3})?$/.test(text.trim())) return NaN;
  const units = text.trim().split(":").map(Number);
  return units.slice(1).some((v) => v >= 60)
    ? NaN
    : units.reduce((sum, v) => sum * 60 + v, 0);
}

function ReviewEditor({
  link,
  save,
  close,
  at = 0,
  requestNow = false,
}: {
  link: Review;
  save: (v: Review) => void;
  close: () => void;
  at?: number;
  requestNow?: boolean;
}) {
  const review = useRequest(link.decision, requestNow);
  const [brand, setBrand] = useState(link.brand);
  const [label, setLabel] = useState(link.action?.label ?? "");
  const [url, setUrl] = useState(link.action?.url ?? "");
  const [title, rename] = useState(link.title),
    [description, describe] = useState(link.description);
  const [allowComments, discuss] = useState(link.allowComments),
    [download, permit] = useState(link.download);
  const [rows, edit] = useState(() =>
    link.chapters.map((c) => ({ time: timestamp(c.time), title: c.title })),
  );
  const [saving, work] = useState(false);
  const { error, run } = useEscapeError();
  const add = (time: number) => {
    edit([
      ...rows,
      {
        title: "",
        time: timestamp(
          Math.min(Math.max(0, link.duration - 0.001), Math.max(0, time)),
        ),
      },
    ]);
  };
  const submit = () =>
    run(async () => {
      const chapters = rows
        .map((c) => ({ time: parseTime(c.time), title: c.title.trim() }))
        .sort((a, b) => a.time - b.time);
      if (
        chapters.some(
          (c, i) =>
            !c.title ||
            !Number.isFinite(c.time) ||
            c.time >= link.duration ||
            (i > 0 && c.time === chapters[i - 1].time),
        )
      )
        throw Error(
          "Each chapter needs a title and a unique start time within the recording.",
        );
      work(true);
      try {
        const updated = await api<Review>("shares/" + link.token, "PATCH", {
          revision: link.revision,
          brand: brand.trim(),
          action:
            label.trim() || url.trim()
              ? { label: label.trim(), url: url.trim() }
              : null,
          ...review.request,
          title,
          description,
          download,
          allowComments,
          chapters,
        });
        save(updated);
      } finally {
        work(false);
      }
    });
  return (
    <form
      className="reviewEdit stack"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label>
        Published title
        <input
          required
          value={title}
          maxLength={256}
          onChange={(e) => rename(e.target.value)}
        />
      </label>
      {review.controls}
      <label>
        Message for viewers
        <textarea
          placeholder="What should viewers look for?"
          rows={3}
          maxLength={1500}
          value={description}
          onChange={(e) => describe(e.target.value)}
        />
      </label>
      <details className="shareAppearance">
        <summary>Brand and call to action</summary>
        <div className="stack">
          <label>
            Brand name
            <input
              placeholder="Ownvero"
              value={brand}
              maxLength={64}
              onChange={(e) => setBrand(e.target.value)}
            />
          </label>
          <label>
            Button label
            <input
              placeholder="Book a demo"
              value={label}
              required={!!url.trim()}
              maxLength={60}
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          <label>
            Destination URL
            <input
              type="url"
              placeholder="https://example.org/book"
              value={url}
              required={!!label.trim()}
              maxLength={2048}
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          <small>
            Use an HTTPS destination. Clear both button fields to remove the
            link.
          </small>
        </div>
      </details>
      <div className="stack tight">
        <div className="between">
          <strong>Chapters</strong>
          <small>{fmt(link.duration, true)} total</small>
        </div>
        {rows.map((c, i) => (
          <div key={i} className="row">
            <input
              aria-label={"Chapter " + (i + 1) + " time"}
              value={c.time}
              onChange={(e) =>
                edit(
                  rows.map((r, j) =>
                    j === i ? { ...r, time: e.target.value } : r,
                  ),
                )
              }
              required
              placeholder="0:00"
            />
            <input
              aria-label={"Chapter " + (i + 1) + " title"}
              required
              maxLength={120}
              value={c.title}
              onChange={(e) =>
                edit(
                  rows.map((r, j) =>
                    j === i ? { ...r, title: e.target.value } : r,
                  ),
                )
              }
              placeholder="Chapter title"
            />
            <Icon
              label={"Remove chapter " + (i + 1)}
              onClick={() => edit(rows.filter((_, j) => i !== j))}
            >
              <X />
            </Icon>
          </div>
        ))}
        <div className="row wrap">
          <button
            type="button"
            disabled={rows.length >= 80}
            onClick={() =>
              add(
                !rows.length || at > 0
                  ? at
                  : (parseTime(rows.at(-1)!.time) || 0) +
                      Math.min(30, link.duration / 4),
              )
            }
          >
            <Plus />
            Add chapter
          </button>
          {!rows.length && link.cues.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const cues = link.cues
                  .filter((c) => c.start < link.duration && c.text.trim())
                  .sort((a, b) => a.start - b.start);
                const suggestions = cues
                  .filter((_, i) => i % Math.ceil(cues.length / 5) === 0)
                  .map((c) => ({
                    time: timestamp(c.start),
                    title: c.text.trim().slice(0, 120),
                  }));
                edit(
                  suggestions.filter(
                    (c, i) =>
                      suggestions.findIndex((r) => r.time === c.time) === i,
                  ),
                );
              }}
            >
              Draft from captions
            </button>
          )}
        </div>
        <small>
          Use minutes and seconds, such as 1:20. Chapters appear in time order.
        </small>
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={allowComments}
          onChange={(e) => discuss(e.target.checked)}
        />
        Allow new comments and replies
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={download}
          onChange={(e) => permit(e.target.checked)}
        />
        Show download button
      </label>
      <small>
        Changes apply to this link. Local project details stay private.
      </small>
      <Notice error={error} />
      <div className="row">
        <button className="primary" disabled={saving}>
          <Check />
          {saving ? "Saving…" : "Save changes"}
        </button>
        <button type="button" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}
function LinkList({ team }: { team: boolean }) {
  const [links, set] = useState<Managed[]>(),
    [query, search] = useState(""),
    [onlyOpen, filter] = useState(false);
  const [editing, edit] = useState<Managed>();
  const [requestNow, request] = useState(false);
  const [status, choose] = useState<Status>("all");
  const [refreshed, stamp] = useState("");
  const serial = useRef(0);
  const { error, run } = useEscapeError();
  const refresh = async () => {
    const id = ++serial.current;
    const result = await api<Managed[]>("shares");
    if (id === serial.current) {
      set(result);
      stamp(
        new Date().toLocaleTimeString(undefined, {
          hour: "numeric",
          minute: "2-digit",
          second: "2-digit",
        }),
      );
    }
  };
  useEffect(() => {
    const update = () => {
      if (!document.hidden) run(refresh);
    };
    update();
    const timer = window.setInterval(update, 30000);
    document.addEventListener("visibilitychange", update);
    return () => {
      serial.current++;
      document.removeEventListener("visibilitychange", update);
      clearInterval(timer);
    };
  }, []);
  const visible = links?.filter(
    (link) =>
      (status === "all" || link.decision?.state === status) &&
      (!onlyOpen || link.activity.open > 0) &&
      link.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <div className="stack libraryLinks">
      <Notice error={error} />
      {local && (
        <small>
          These links work on this device. Use an HTTPS server to reach other
          people.
        </small>
      )}
      {!links && !error && <p>Loading links…</p>}
      {links?.length === 0 && (
        <div className="empty">
          <Link2 />
          <h3>No shared links</h3>
          <p>Open a video in Studio and choose Share to publish it here.</p>
        </div>
      )}
      {!!links?.length && (
        <ReviewQueue items={links} filter={status} choose={choose} />
      )}
      {!!links?.length && (
        <div className="row wrap">
          <label className="reviewSearch grow">
            <Search />
            <input
              type="search"
              aria-label="Search shared links"
              placeholder="Search links"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <button aria-pressed={onlyOpen} onClick={() => filter(!onlyOpen)}>
            Open threads
          </button>
          <small className="reviewStamp">Updated {refreshed}</small>
          <Icon label="Refresh shared links" onClick={() => run(refresh)}>
            <RefreshCw />
          </Icon>
        </div>
      )}
      {visible?.length === 0 && !!links?.length && <p>No matching links.</p>}
      {visible?.map((link) => (
        <section className="managedLink" key={link.token}>
          <div className="between wrap">
            <div className="grow">
              <a
                className="managedTitle"
                href={href(link.token)}
                target="_blank"
                rel="noreferrer"
              >
                {link.title} <ArrowUpRight />
              </a>
              <div className="linkSub">
                {link.locked ? (
                  <>
                    <Lock /> Password required
                  </>
                ) : (
                  <>
                    <Link2 /> {audiences[link.audience]}
                  </>
                )}{" "}
                · {fmt(link.duration)} ·{" "}
                {link.expiresAt
                  ? "Expires " + new Date(link.expiresAt).toLocaleString()
                  : "No expiry"}
              </div>
            </div>
            <div className="row tight wrap">
              {!link.decision && (
                <button
                  onClick={() => {
                    request(true);
                    edit(link);
                  }}
                >
                  Request review
                </button>
              )}
              {link.audience === "public" && (
                <CopyText
                  title="Copy embed code"
                  value={`<iframe title="Video player" src="${location.origin}/embed/${link.token}" width="640" height="400" loading="lazy" allowfullscreen></iframe>`}
                />
              )}
              <CopyText value={href(link.token)} />
              <Icon
                label="Edit shared link"
                onClick={() => {
                  request(false);
                  edit(link);
                }}
              >
                <PencilLine />
              </Icon>
              <Icon
                label="Revoke link"
                onClick={() =>
                  run(async () => {
                    if (
                      confirm(
                        "Revoke this link and delete its shared copy, reviews, reactions and comments?",
                      )
                    ) {
                      await api("shares/" + link.token, "DELETE");
                      await refresh();
                    }
                  })
                }
              >
                <Trash2 />
              </Icon>
            </div>
          </div>
          <ManagedDecision
            key={link.decision?.number}
            link={link}
            edit={() => {
              request(link.decision?.state !== "open");
              edit(link);
            }}
          />
          <div className="activityRow">
            {link.countViews && (
              <span>
                <Eye /> {link.views} open{link.views === 1 ? "" : "s"}
              </span>
            )}
            {link.countViews && link.playback && (
              <>
                <span>
                  <Play /> {link.playback.plays} start
                  {link.playback.plays === 1 ? "" : "s"}
                </span>
                <span>
                  <CheckCircle2 /> {link.playback.finishes} finish
                  {link.playback.finishes === 1 ? "" : "es"}
                </span>
                {(link.action || !!link.playback.clicks) && (
                  <span>
                    <ArrowUpRight /> {link.playback.clicks} action click
                    {link.playback.clicks === 1 ? "" : "s"}
                  </span>
                )}
              </>
            )}
            <span>
              <MessagesSquare /> {link.activity.comments} comment
              {link.activity.comments === 1 ? "" : "s"}
            </span>
            <span>
              <MessageSquareText /> {link.activity.open} open thread
              {link.activity.open === 1 ? "" : "s"}
            </span>
            {responses.map(([key, label, Glyph]) => (
              <span key={key} title={label}>
                <Glyph aria-label={label} /> {link.activity[key]}
              </span>
            ))}
          </div>
        </section>
      ))}
      {!!links?.length && (
        <small>
          {links[0].countViews &&
            "Opens include repeat API reads. Starts, finishes and action clicks count once each per page load and exclude embedded players. "}
          Reactions are anonymous.
        </small>
      )}
      {editing && (
        <Modal title="Edit shared link" close={() => edit(undefined)}>
          <ReviewEditor
            link={editing}
            requestNow={requestNow}
            close={() => edit(undefined)}
            save={(v) => {
              serial.current++;
              set((current) =>
                current?.map((l) =>
                  l.token === v.token && l.revision <= v.revision
                    ? { ...l, ...v }
                    : l,
                ),
              );
              edit(undefined);
            }}
          />
        </Modal>
      )}
      {team && (
        <button
          onClick={() =>
            run(async () => {
              await api("session", "DELETE");
              location.reload();
            })
          }
        >
          Sign out of publishing
        </button>
      )}
    </div>
  );
}

function Highlights({ text, query }: { text: string; query: string }) {
  const pos = text.toLowerCase().indexOf(query.toLowerCase());
  if (!query || pos < 0) return text;
  return (
    <>
      {text.slice(0, pos)}
      <mark>{text.slice(pos, pos + query.length)}</mark>
      {text.slice(pos + query.length)}
    </>
  );
}

function Reader({
  share,
  time,
  jump,
  chapters,
}: {
  share: Review;
  time: number;
  jump: (t: number) => void;
  chapters: boolean;
}) {
  const [q, search] = useState("");
  const list = useMemo(
    () =>
      chapters
        ? share.chapters.map((c, i) => ({
            text: c.title,
            start: c.time,
            end: share.chapters[i + 1]?.time ?? share.duration,
          }))
        : share.cues,
    [chapters, share.cues, share.chapters, share.duration],
  );
  const results = useMemo(
    () =>
      list.filter((c) => c.text.toLowerCase().includes(q.trim().toLowerCase())),
    [list, q],
  );
  const [limit, show] = useState(100);
  const active = results.findIndex((c) => c.start <= time && c.end > time);
  const live = useRef<HTMLButtonElement>(null);
  return (
    <>
      {!chapters && (
        <div className="row tight">
          <label className="reviewSearch grow">
            <Search />
            <input
              type="search"
              aria-label="Search transcript"
              placeholder="Find a phrase"
              value={q}
              onChange={(e) => {
                search(e.target.value);
                show(100);
              }}
            />
          </label>
          {active >= 0 && (
            <Icon
              label="Find current caption"
              onClick={() => {
                show(Math.max(limit, active + 1));
                requestAnimationFrame(() =>
                  live.current?.scrollIntoView({ block: "center" }),
                );
              }}
            >
              <Clock3 />
            </Icon>
          )}
        </div>
      )}
      <div className="reading">
        {q && <small role="status">{results.length} matches</small>}
        {results.slice(0, limit).map((c, i) => (
          <button
            key={i}
            ref={active === i ? live : undefined}
            className="cue"
            aria-current={active === i}
            onClick={() => jump(c.start)}
          >
            <time>{fmt(c.start, true)}</time>
            <span>
              <Highlights query={q.trim()} text={c.text} />
            </span>
          </button>
        ))}
        {results.length > limit && (
          <button onClick={() => show(limit + 100)}>Show more</button>
        )}
      </div>
    </>
  );
}

type DraftMark = { mark: Mark; time: number };
function DiscussionPanel({
  guest,
  draft,
  clearMark,
  place,
  placing,
  showPin,
  comments,
  refresh,
  path,
  time,
  jump,
  pause,
  share,
  thread,
}: {
  guest: [string, (name: string) => void];
  draft?: DraftMark;
  clearMark: () => void;
  place: () => void;
  placing: boolean;
  showPin: (c: Discussion) => void;
  comments: Discussion[];
  refresh: () => Promise<void>;
  path: string;
  time: number;
  jump: (time: number) => void;
  pause: () => void;
  share: Review;
  thread: string;
}) {
  const [name, author] = guest;
  const [message, body] = useState(""),
    [parent, reply] = useState("");
  const [sending, pending] = useState(false),
    [pin, setPin] = useState<number>(),
    [filter, choose] = useState("All");
  const { error, run } = useEscapeError();
  const field = useRef<HTMLTextAreaElement>(null),
    composer = useRef<HTMLFormElement>(null);
  const at = Math.min(time, share.duration);
  const selected = draft?.time ?? pin ?? at;
  useEffect(() => {
    if (!draft) return;
    setPin(draft.time);
    field.current?.focus({ preventScroll: true });
    composer.current?.scrollIntoView({ block: "nearest" });
  }, [draft]);
  const roots = useMemo(
    () => comments.filter((c) => !c.parent).sort((a, b) => a.time - b.time),
    [comments],
  );
  const replies = useMemo(() => {
    const groups = new Map<string, Discussion[]>();
    for (const item of comments)
      if (item.parent)
        groups.set(item.parent, [...(groups.get(item.parent) || []), item]);
    return groups;
  }, [comments]);
  const visible = roots.filter(
    (c) => filter === "All" || c.resolved === (filter === "Resolved"),
  );
  useEffect(() => {
    if (!thread) return;
    choose("All");
    requestAnimationFrame(() =>
      document
        .getElementById("note-" + thread.split(".")[0])
        ?.scrollIntoView({ block: "nearest" }),
    );
  }, [thread]);
  function submit() {
    if (sending || !message.trim() || !name.trim()) return;
    run(async () => {
      pending(true);
      try {
        const sent = await api<Discussion>(path + "/comments", "POST", {
          author: name,
          body: message,
          time: selected,
          ...(draft ? { mark: draft.mark } : {}),
          ...(parent ? { parent } : {}),
        });
        body("");
        clearMark();
        reply("");
        setPin(undefined);
        choose("All");
        await refresh();
        requestAnimationFrame(() =>
          document
            .getElementById("note-" + sent.id)
            ?.scrollIntoView({ block: "nearest" }),
        );
      } finally {
        pending(false);
      }
    });
  }
  function note(c: Discussion) {
    return (
      <div
        key={c.id}
        id={"note-" + c.id}
        className={
          "comment reviewNote " +
          (c.parent ? "isReply " : "") +
          (thread.startsWith(c.id) ? "selectedNote" : "")
        }
      >
        <div className="row tight">
          {c.parent ? (
            <CornerDownRight />
          ) : (
            <span aria-hidden="true" className="avatar">
              {Array.from(c.author)[0].toUpperCase()}
            </span>
          )}
          <strong className="grow">{c.author}</strong>
          <button
            className="pinTime"
            onClick={() => showPin(c)}
            title={c.mark ? "Show pin on video" : "Jump to comment"}
          >
            {c.mark && <MapPin />}
            {fmt(c.time, true)}
          </button>
        </div>
        <p>{c.body}</p>
        {!c.parent && (
          <div className="noteActions">
            {c.resolved && (
              <span>
                <CheckCircle2 /> Resolved
              </span>
            )}
            {share.allowComments && !c.resolved && (
              <button
                onClick={() => {
                  pause();
                  clearMark();
                  reply(c.id);
                  setPin(c.time);
                  field.current?.focus();
                  composer.current?.scrollIntoView({ block: "nearest" });
                }}
              >
                <Reply />
                Reply
              </button>
            )}
            {share.canManage && (
              <button
                onClick={() =>
                  run(async () => {
                    await api(path + "/comments/" + c.id, "PATCH", {
                      resolved: !c.resolved,
                    });
                    await refresh();
                  })
                }
              >
                {c.resolved ? <Undo2 /> : <CheckCheck />}
                {c.resolved ? "Reopen" : "Resolve"}
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
  return (
    <>
      {share.allowComments ? (
        <form
          ref={composer}
          className="reviewComposer"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {parent && (
            <button
              className="replyBar"
              type="button"
              onClick={() => {
                reply("");
                setPin(at);
              }}
            >
              Cancel reply to {comments.find((c) => c.id === parent)?.author}
              <X />
            </button>
          )}
          <input
            aria-label="Display name"
            required
            placeholder="Display name"
            value={name}
            maxLength={60}
            onChange={(e) => author(e.target.value)}
          />
          <textarea
            ref={field}
            aria-label="Comment"
            placeholder="Leave a comment…"
            rows={3}
            value={message}
            maxLength={2000}
            required
            onFocus={() => {
              pause();
              setPin((v) => v ?? at);
            }}
            onChange={(e) => body(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                composer.current?.requestSubmit();
              }
            }}
          />
          <div className="between">
            <div className="row tight">
              <button
                type="button"
                className="pinTime"
                title={
                  draft ? "Go to pinned frame" : "Use current playback time"
                }
                onClick={() => (draft ? jump(draft.time) : setPin(at))}
              >
                <Clock3 />
                {fmt(selected, true)}
              </button>
              {!parent && !share.audioOnly && (
                <Icon
                  className="pinAction"
                  aria-pressed={placing || !!draft}
                  label={
                    draft
                      ? "Remove video pin"
                      : placing
                        ? "Cancel pin"
                        : "Pin on video"
                  }
                  onClick={() => (draft || placing ? clearMark() : place())}
                >
                  {draft || placing ? <X /> : <MapPin />}
                </Icon>
              )}
            </div>
            <button
              className="primary"
              disabled={sending || placing || !name.trim() || !message.trim()}
            >
              <Send />
              {parent ? "Send reply" : "Comment"}
            </button>
          </div>
          {draft && (
            <small className="hasMark">
              <MapPin /> Video pin attached
            </small>
          )}
        </form>
      ) : (
        <p className="smallHint">This discussion is read-only.</p>
      )}
      <Notice error={error} />
      <div className="between">
        {roots.length ? (
          <select
            aria-label="Filter threads"
            className="threadFilter"
            value={filter}
            onChange={(e) => choose(e.target.value)}
          >
            {["All", "Open", "Resolved"].map((f) => (
              <option key={f} value={f}>
                {f} threads
              </option>
            ))}
          </select>
        ) : (
          <small>Guest names are unverified</small>
        )}
        <Icon label="Refresh comments" onClick={() => run(refresh)}>
          <RefreshCw />
        </Icon>
      </div>
      {!visible.length ? (
        <div className="quiet">
          <MessagesSquare />
          <strong>
            {!roots.length ? "No comments yet" : "No matching threads"}
          </strong>
          {!roots.length && share.allowComments && (
            <p>
              Pause at a moment and leave a note for everyone with the link.
            </p>
          )}
        </div>
      ) : (
        <div>
          {visible.map((c) => (
            <div key={c.id}>
              {note(c)}
              {replies.get(c.id)?.map(note)}
            </div>
          ))}
          <small>Guest names are unverified</small>
        </div>
      )}
    </>
  );
}

function Feedback({
  share,
  onChange,
}: {
  share: Review;
  onChange: (reaction: ResponseKind | null) => void;
}) {
  const [busy, send] = useState(false);
  const { error, run } = useEscapeError();
  return (
    <div className="feedback">
      <div
        className="row tight wrap"
        role="group"
        aria-label="React to this video"
      >
        {responses.map(([id, label, Glyph]) => (
          <button
            key={id}
            disabled={busy}
            aria-pressed={share.reaction === id}
            onClick={() =>
              run(async () => {
                send(true);
                try {
                  const result = await api<{ reaction: ResponseKind | null }>(
                    "shares/" + share.token + "/reaction",
                    "POST",
                    { reaction: share.reaction === id ? null : id },
                  );
                  onChange(result.reaction);
                } finally {
                  send(false);
                }
              })
            }
          >
            <Glyph />
            {label}
          </button>
        ))}
      </div>
      <small>
        {share.reaction
          ? "Reaction saved. Select it again to remove it."
          : "React anonymously. A cookie remembers your choice for this link."}
      </small>
      <Notice error={error} />
    </div>
  );
}

function Watch({
  link,
  setLink,
}: {
  link: Review;
  setLink: React.Dispatch<React.SetStateAction<Review | undefined>>;
}) {
  const video = useRef<HTMLVideoElement>(null),
    stage = useRef<HTMLDivElement>(null),
    panel = useRef<HTMLElement>(null);
  const [time, clock] = useState(0),
    [playing, play] = useState(false),
    [muted, mute] = useState(false);
  const [speed, rate] = useState(1),
    [volume, loudness] = useState(1),
    [full, expand] = useState(false);
  const [ready, loaded] = useState(false),
    [track, caption] = useState(""),
    [cc, showCC] = useState(!!link.cues.length);
  const [tab, select] = useState("Comments"),
    [open, show] = useState(true),
    [editing, edit] = useState<Review>();
  const [thread, highlight] = useState(""),
    [shortcuts, keys] = useState(false);
  const [comments, update] = useState<Discussion[]>([]);
  const [broken, fail] = useState("");
  const { error, run } = useEscapeError();
  const base = "shares/" + link.token;
  const sent = useRef(new Set<string>());
  function count(event: "play" | "finish" | "click") {
    if (!link.countViews || sent.current.has(event)) return;
    sent.current.add(event);
    void api(base + "/event", "POST", { event }).catch(() =>
      sent.current.delete(event),
    );
  }
  const guest = useState("");
  const [placing, place] = useState(false);
  const [draft, mark] = useState<DraftMark>();
  function amend(next: Partial<Review>) {
    setLink((current) =>
      !current ||
      (next.revision !== undefined && current.revision > next.revision)
        ? current
        : { ...current, ...next },
    );
  }
  function clearMark() {
    place(false);
    mark(undefined);
  }
  const visibleDraft =
    !playing && draft && Math.abs(draft.time - time) < 0.18
      ? draft.mark
      : undefined;
  const marks = useMemo(
    () =>
      !playing
        ? comments
            .filter(
              (c) =>
                c.mark &&
                Math.abs(c.time - time) < 0.18 &&
                (!c.resolved || thread.startsWith(c.id)),
            )
            .sort(
              (a, b) =>
                Number(thread.startsWith(b.id)) -
                Number(thread.startsWith(a.id)),
            )
            .slice(0, 12)
        : [],
    [comments, time, thread, playing],
  );
  const pins = useMemo(
    () => comments.filter((c) => !c.parent && !c.resolved),
    [comments],
  );
  const [delayed, delay] = useState(false);
  const lastRequest = useRef(0);
  async function refresh() {
    // A poll that started before a new comment must not overwrite the reply.
    const request = ++lastRequest.current;
    try {
      const result = await api<
        | Discussion[]
        | {
            comments: Discussion[];
            review: Partial<Review>;
          }
      >(base + "/comments?review=1");
      if (request !== lastRequest.current) return;
      if (Array.isArray(result)) {
        update(result);
      } else {
        update(result.comments);
        amend(result.review);
        if (!result.review.allowComments) clearMark();
      }
      delay(false);
    } catch (e) {
      if (request !== lastRequest.current) return;
      if (e instanceof HttpError && [401, 403, 404].includes(e.status)) {
        video.current?.pause();
        video.current?.removeAttribute("src");
        video.current?.load();
        fail(
          "Access is no longer available. Reload the page to check this link.",
        );
      } else {
        delay(true);
      }
    }
  }
  useEffect(() => {
    document.title = link.title + " · Ownvero";
  }, [link.title]);
  useEffect(() => {
    const poll = () => {
      if (!document.hidden) void refresh();
    };
    poll();
    document.addEventListener("visibilitychange", poll);
    const timer = window.setInterval(poll, 20000);
    return () => {
      ++lastRequest.current;
      document.removeEventListener("visibilitychange", poll);
      clearInterval(timer);
    };
  }, [base]);
  useEffect(() => {
    const changed = () => expand(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  useEffect(() => {
    if (!link.cues.length) return;
    const cues = link.cues.map((c, i) => ({
      ...c,
      // Keep adjacent captions from stacking when paused on a chapter boundary.
      end:
        link.cues[i + 1]?.start === c.end && c.end - c.start > 0.002
          ? c.end - 0.001
          : c.end,
      text: c.text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replace(/\n\s*\n/g, "\n"),
    }));
    const url = URL.createObjectURL(
      new Blob([subtitles(cues)], { type: "text/vtt" }),
    );
    caption(url);
    return () => URL.revokeObjectURL(url);
  }, [link.cues]);
  function jump(at: number) {
    const v = video.current;
    if (!v) return;
    const limit = Number.isFinite(v.duration)
      ? Math.min(v.duration, link.duration)
      : link.duration;
    v.currentTime = Math.min(limit, Math.max(0, at));
    clock(v.currentTime);
  }
  function pause() {
    video.current?.pause();
  }
  function toggle() {
    const v = video.current;
    if (!v) return;
    if (!v.paused) {
      v.pause();
      return;
    }
    if (v.ended) jump(0);
    run(() => v.play());
  }
  function toggleCC() {
    const t = video.current?.textTracks[0];
    if (t) {
      t.mode = cc ? "hidden" : "showing";
      showCC(!cc);
    }
  }
  function silence() {
    const v = video.current!;
    if (v.volume === 0) {
      v.volume = 0.8;
      v.muted = false;
    } else v.muted = !v.muted;
  }
  function fullScreen() {
    if (document.fullscreenElement) run(() => document.exitFullscreen());
    else if (document.fullscreenEnabled)
      run(() => stage.current!.requestFullscreen());
    else
      (
        video.current as
          (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null
      )?.webkitEnterFullscreen?.();
  }
  function pip() {
    run(async () => {
      if (document.pictureInPictureElement)
        await document.exitPictureInPicture();
      else await video.current!.requestPictureInPicture();
    });
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        editing ||
        shortcuts ||
        placing ||
        document.querySelector("dialog[open]") ||
        (e.target instanceof HTMLElement &&
          e.target.closest(
            e.key === " "
              ? "textarea,input,select,button,a,[contenteditable]"
              : "textarea,input,select,[contenteditable]",
          ))
      )
        return;
      const v = video.current;
      if (!v) return;
      switch (e.key.toLowerCase()) {
        case " ":
        case "k":
          toggle();
          break;
        case "[":
        case "]": {
          if (!link.chapters.length) return;
          const target = chapterSkip(
            link.chapters,
            v.currentTime,
            e.key === "[" ? -1 : 1,
          );
          if (target !== undefined) jump(target);
          break;
        }
        case "arrowleft":
          jump(v.currentTime - 5);
          break;
        case "arrowright":
          jump(v.currentTime + 5);
          break;
        case "f":
          fullScreen();
          break;
        case "m":
          silence();
          break;
        case "c":
          toggleCC();
          break;
        case "t":
          show(!open);
          break;
        case "?":
          keys(true);
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open, cc, editing, shortcuts, link.duration, link.chapters, placing]);
  const available = [
    "Comments",
    ...(link.cues.length ? ["Transcript"] : []),
    ...(link.chapters.length ? ["Chapters"] : []),
  ];
  const selected = available.includes(tab) ? tab : "Comments";
  function reveal(name: string) {
    if (document.fullscreenElement) run(() => document.exitFullscreen());
    select(name);
    show(true);
    requestAnimationFrame(() =>
      panel.current?.scrollIntoView({ block: "nearest" }),
    );
  }
  function note(c: Discussion) {
    pause();
    jump(c.time);
    highlight(c.id + "." + Date.now());
    reveal("Comments");
  }
  const percentage = (v: number) =>
    Math.max(0, Math.min(100, (v / link.duration) * 100)) + "%";
  const hasFullScreen =
    document.fullscreenEnabled ||
    "webkitEnterFullscreen" in HTMLVideoElement.prototype;
  return (
    <div className="review">
      <header className="reviewTop">
        {link.brand ? (
          <strong className="reviewBrand" title={link.brand}>
            {link.brand}
          </strong>
        ) : (
          <Logo />
        )}
        <div className="row tight">
          <Icon
            className="desktopOnly"
            label="Keyboard shortcuts"
            onClick={() => keys(true)}
          >
            <Keyboard />
          </Icon>
          <Theme />
          <CopyText value={href(link.token)} />
        </div>
      </header>
      <main className={"reviewLayout " + (open ? "" : "focusView")}>
        <section className="screening" aria-label="Video">
          <div ref={stage} className="reviewStage">
            <div className="movingFrame">
              <video
                playsInline
                ref={video}
                preload="auto"
                src={"/api/" + base + "/media"}
                controlsList={link.download ? "" : "nodownload"}
                aria-label={link.title}
                onClick={toggle}
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  const at = Number(
                    new URLSearchParams(location.search).get("t"),
                  );
                  if (Number.isFinite(at) && at > 0 && at < link.duration)
                    jump(at);
                  loaded(true);
                  mute(v.muted);
                  loudness(v.volume);
                }}
                onError={() =>
                  fail(
                    "This media could not be loaded. Check your access and browser format support.",
                  )
                }
                onPlaying={() => count("play")}
                onEnded={() => count("finish")}
                onPlay={() => {
                  play(true);
                  place(false);
                }}
                onPause={() => play(false)}
                onTimeUpdate={(e) => clock(e.currentTarget.currentTime)}
                onVolumeChange={(e) => {
                  mute(e.currentTarget.muted);
                  loudness(e.currentTarget.volume);
                }}
                onRateChange={(e) => rate(e.currentTarget.playbackRate)}
              >
                {track && link.cues.length > 0 && (
                  <track
                    kind="captions"
                    srcLang="und"
                    label="Transcript"
                    src={track}
                    default={cc}
                    onLoad={(e) => {
                      e.currentTarget.track.mode = cc ? "showing" : "hidden";
                    }}
                  />
                )}
              </video>
              {link.audioOnly && (
                <div className="soundOnly">
                  <Music2 /> Audio recording
                </div>
              )}
              {!link.audioOnly && !broken && (
                <PinLayer
                  video={video}
                  editing={placing}
                  draft={visibleDraft}
                  marks={marks}
                  select={note}
                  cancel={() => place(false)}
                  place={(point) => {
                    place(false);
                    mark({
                      time: Math.min(
                        video.current?.currentTime ?? time,
                        link.duration,
                      ),
                      mark: point,
                    });
                    select("Comments");
                    show(true);
                  }}
                />
              )}
              {!playing &&
                ready &&
                !broken &&
                !placing &&
                !visibleDraft &&
                !marks.length && (
                  <button
                    className="heroPlay"
                    aria-label="Play video"
                    onClick={toggle}
                  >
                    <Play fill="currentColor" />
                  </button>
                )}
              {!ready && !broken && (
                <span role="status" className="mediaStatus">
                  Loading video…
                </span>
              )}
              {broken && (
                <span role="alert" className="mediaStatus">
                  {broken}
                </span>
              )}
            </div>
            <div className="reviewTransport">
              <ChapterBar
                chapters={link.chapters}
                time={time}
                jump={jump}
                reveal={() => reveal("Chapters")}
              />
              <div className="reviewSeek">
                <div className="seekLine">
                  <span style={{ width: percentage(time) }} />
                </div>
                {link.chapters.map((c) => (
                  <i key={c.time} style={{ left: percentage(c.time) }} />
                ))}
                <input
                  type="range"
                  aria-label="Seek video"
                  step=".01"
                  min={0}
                  max={link.duration}
                  value={Math.min(time, link.duration)}
                  aria-valuetext={fmt(time, true)}
                  onChange={(e) => jump(+e.target.value)}
                />
                {pins.slice(0, 60).map((c) => (
                  <button
                    key={c.id}
                    title={c.author + " · " + c.body}
                    aria-label={
                      "Comment by " + c.author + " at " + fmt(c.time, true)
                    }
                    style={{ left: percentage(c.time) }}
                    onClick={() => note(c)}
                  />
                ))}
              </div>
              <div className="controlStrip">
                <Icon label={playing ? "Pause" : "Play"} onClick={toggle}>
                  {playing ? (
                    <Pause fill="currentColor" />
                  ) : (
                    <Play fill="currentColor" />
                  )}
                </Icon>
                <Icon
                  className="smallHide"
                  label="Back 5 seconds"
                  onClick={() => jump(time - 5)}
                >
                  <RotateCcw />
                </Icon>
                <Icon
                  className="smallHide"
                  label="Forward 5 seconds"
                  onClick={() => jump(time + 5)}
                >
                  <RotateCw />
                </Icon>
                <Icon
                  label={muted || volume === 0 ? "Unmute" : "Mute"}
                  onClick={silence}
                >
                  {muted || volume === 0 ? <VolumeX /> : <Volume2 />}
                </Icon>
                <input
                  className="volume"
                  type="range"
                  min="0"
                  max="1"
                  step=".05"
                  aria-label="Playback volume"
                  value={muted ? 0 : volume}
                  onChange={(e) => {
                    video.current!.muted = false;
                    video.current!.volume = +e.target.value;
                  }}
                />
                <time>
                  {fmt(time)}
                  <span> / {fmt(link.duration)}</span>
                </time>
                <div className="grow" />
                <select
                  aria-label="Playback speed"
                  value={speed}
                  onChange={(e) => {
                    video.current!.playbackRate = +e.target.value;
                  }}
                >
                  {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((n) => (
                    <option key={n} value={n}>
                      {n}×
                    </option>
                  ))}
                </select>
                {!!track && (
                  <Icon label="Captions" aria-pressed={cc} onClick={toggleCC}>
                    <Captions />
                  </Icon>
                )}
                {!link.audioOnly && document.pictureInPictureEnabled && (
                  <Icon
                    className="smallHide"
                    label="Picture in picture"
                    onClick={pip}
                  >
                    <PictureInPicture2 />
                  </Icon>
                )}
                {hasFullScreen && (
                  <Icon
                    label={full ? "Exit fullscreen" : "Fullscreen"}
                    onClick={fullScreen}
                  >
                    {full ? <Minimize /> : <Maximize />}
                  </Icon>
                )}
              </div>
            </div>
          </div>
          <Notice error={error} />
          <div className="reviewActions">
            <div className="reviewMeta">
              {link.locked ? (
                <>
                  <Lock /> Password protected
                </>
              ) : (
                <>
                  <Link2 /> {audiences[link.audience]}
                </>
              )}
              <span>·</span>
              {date(link.published)}
            </div>
            <div className="row tight wrap">
              <CopyText
                title={"Link at " + fmt(time)}
                value={href(link.token) + "?t=" + time.toFixed(2)}
              />
              {link.download && (
                <a
                  className="button downloadMedia"
                  aria-label="Download video"
                  title="Download video"
                  download
                  href={"/api/" + base + "/media?download=1"}
                >
                  <Download />
                </a>
              )}
              <Icon
                label={open ? "Hide discussion" : "Show discussion"}
                onClick={() => show(!open)}
              >
                {open ? <PanelRightClose /> : <PanelRightOpen />}
              </Icon>
              {link.canManage && (
                <Icon
                  label="Edit shared link"
                  onClick={() => {
                    pause();
                    edit(link);
                  }}
                >
                  <PencilLine />
                </Icon>
              )}
            </div>
          </div>
          <h1>{link.title}</h1>
          {link.description && (
            <p className="reviewDescription">{link.description}</p>
          )}
          {link.action && (
            <a
              className="button primary reviewActionLink"
              href={link.action.url}
              rel="noreferrer"
              target="_blank"
              onClick={() => count("click")}
            >
              {link.action.label} <ArrowUpRight />
            </a>
          )}
          <Feedback share={link} onChange={(reaction) => amend({ reaction })} />
        </section>
        <aside
          ref={panel}
          hidden={!open}
          className="reviewRail"
          aria-label="Review"
        >
          <DecisionCard
            key={link.decision?.number}
            link={link}
            time={Math.min(time, link.duration)}
            jump={(at) => {
              pause();
              jump(at);
              stage.current?.scrollIntoView({ block: "nearest" });
            }}
            pause={pause}
            apply={amend}
            refresh={refresh}
            guest={guest}
          />
          <div className="reviewTabs">
            {available.map((name) => (
              <button
                key={name}
                aria-label={name}
                aria-pressed={selected === name}
                onClick={() => select(name)}
              >
                {name}
                {name === "Comments" && !!comments.length && (
                  <span>{comments.length}</span>
                )}
              </button>
            ))}
          </div>
          <div className="reviewPane">
            <div hidden={selected !== "Comments"}>
              {delayed && (
                <p className="muted" role="status">
                  Comments may be out of date. Reconnecting…
                </p>
              )}
              <DiscussionPanel
                guest={guest}
                draft={draft}
                placing={placing}
                clearMark={clearMark}
                place={() => {
                  if (ready && !broken) {
                    pause();
                    place(true);
                  }
                }}
                showPin={(c) => {
                  pause();
                  jump(c.time);
                  highlight(c.id + "." + Date.now());
                  stage.current?.scrollIntoView({ block: "nearest" });
                }}
                comments={comments}
                refresh={refresh}
                path={base}
                time={time}
                jump={jump}
                pause={pause}
                share={link}
                thread={thread}
              />
            </div>
            {selected !== "Comments" && (
              <Reader
                key={selected}
                share={link}
                time={time}
                jump={(at) => {
                  jump(at);
                  stage.current?.scrollIntoView({ block: "nearest" });
                }}
                chapters={selected === "Chapters"}
              />
            )}
          </div>
        </aside>
      </main>
      {editing && (
        <Modal title="Edit shared link" close={() => edit(undefined)}>
          <ReviewEditor
            link={editing}
            at={time}
            save={(newLink) => {
              amend(newLink);
              edit(undefined);
            }}
            close={() => edit(undefined)}
          />
        </Modal>
      )}
      {shortcuts && (
        <Modal title="Keyboard shortcuts" close={() => keys(false)}>
          <div className="stack tight">
            {[
              ["Play or pause", "Space / K"],
              ["Seek five seconds", "← / →"],
              ...(link.chapters.length
                ? [["Previous or next chapter", "[ / ]"]]
                : []),
              ["Mute or unmute", "M"],
              ["Toggle discussion", "T"],
              ...(track ? [["Toggle captions", "C"]] : []),
              ...(hasFullScreen ? [["Fullscreen", "F"]] : []),
              ["Post comment", "⌘ / Ctrl + Enter"],
            ].map(([action, key]) => (
              <div key={key} className="between">
                {action}
                <kbd>{key}</kbd>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </div>
  );
}

export function Viewer({ token }: { token: string }) {
  const base = "shares/" + token;
  const [share, set] = useState<Review>(),
    [locked, lock] = useState<"team" | "password" | false>(false),
    [password, pass] = useState(""),
    [busy, work] = useState(false);
  const { error, run } = useEscapeError();
  async function open() {
    try {
      set(await api<Review>(base));
      lock(false);
      pass("");
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) lock("password");
      else if (e instanceof HttpError && e.status === 403) lock("team");
      else if (e instanceof HttpError && e.status === 404) {
        lock(false);
        throw Error(
          "This link has expired, was revoked or is unavailable to your account.",
        );
      } else throw e;
    }
  }
  useEffect(() => {
    run(open);
  }, [base]);
  if (share) return <Watch link={share} setLink={set} />;
  return (
    <div className="review">
      <header className="reviewTop">
        <Logo />
        <Theme />
      </header>
      <main className="reviewGate">
        {locked ? (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                work(true);
                try {
                  if (locked === "team")
                    await api("session", "POST", { key: password });
                  else await api(base + "/unlock", "POST", { password });
                  pass("");
                  await open();
                } finally {
                  work(false);
                }
              });
            }}
          >
            <div className="gateIcon">
              <Lock />
            </div>
            <h1>Private video</h1>
            <p>
              {locked === "team"
                ? "Sign in with a key for the workspace that published this video."
                : "Enter the password from the person who shared this recording."}
            </p>
            <label>
              {locked === "team" ? "Workspace key" : "Password"}
              <input
                type="password"
                required
                maxLength={locked === "team" ? undefined : 256}
                value={password}
                onChange={(e) => pass(e.target.value)}
              />
            </label>
            <Notice error={error} />
            <button className="primary" disabled={busy}>
              <Unlock />
              {busy
                ? "Checking…"
                : locked === "team"
                  ? "Sign in to workspace"
                  : "Unlock video"}
            </button>
          </form>
        ) : error ? (
          <div className="stack">
            <div className="gateIcon">
              <Link2 />
            </div>
            <h1>Video unavailable</h1>
            <p>{error}</p>
            <button onClick={() => run(open)}>Try again</button>
          </div>
        ) : (
          <p role="status">Opening video…</p>
        )}
      </main>
    </div>
  );
}

export function Directory({ team }: { team: boolean }) {
  return (
    <div className="review">
      <header className="reviewTop">
        <Logo />
        <Theme />
      </header>
      <main className="videoDirectory stack">
        <h1>{team ? "Workspace videos" : "Public videos"}</h1>
        {team ? (
          <Gate viewing>
            <PublishedVideos scope="team" />
          </Gate>
        ) : (
          <PublishedVideos scope="public" />
        )}
      </main>
    </div>
  );
}

function PublishedVideos({ scope }: { scope: "team" | "public" }) {
  type Item = Pick<Review, "token" | "title" | "duration" | "published"> & {
    brand: string;
  };
  const [items, setItems] = useState<Item[]>([]);
  const [next, setNext] = useState<number | null>(0);
  const [query, search] = useState("");
  const [loading, setLoading] = useState(false);
  const { error, run } = useEscapeError();
  const load = () =>
    run(async () => {
      if (loading || next === null) return;
      setLoading(true);
      try {
        const result = await api<{ items: Item[]; next: number | null }>(
          "library/" + scope + "?offset=" + next,
        );
        setItems((current) =>
          Array.from(
            new Map(
              [...current, ...result.items].map((item) => [item.token, item]),
            ).values(),
          ),
        );
        setNext(result.next);
      } finally {
        setLoading(false);
      }
    });
  useEffect(load, [scope]);
  const visible = items.filter((item) =>
    (item.title + " " + item.brand)
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <Notice error={error} />
      {!!items.length && (
        <label className="reviewSearch">
          <Search />
          <input
            type="search"
            placeholder="Filter loaded titles and brands"
            aria-label="Filter loaded videos"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
      )}
      {visible.map((item) => (
        <a key={item.token} className="directoryVideo" href={href(item.token)}>
          <Play />
          <div>
            <strong>{item.title}</strong>
            <small>
              {item.brand && item.brand + " · "}
              {date(item.published)} · {fmt(item.duration)}
            </small>
          </div>
        </a>
      ))}
      {!visible.length && !loading && !error && (
        <p>
          {items.length
            ? "No matching titles."
            : "No videos have been published here yet."}
        </p>
      )}
      {next !== null && (
        <button disabled={loading} onClick={load}>
          {loading ? "Loading…" : error ? "Try again" : "Load more videos"}
        </button>
      )}
    </>
  );
}
