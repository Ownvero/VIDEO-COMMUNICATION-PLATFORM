import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Download,
  Link2,
  Lock,
  MessageCircle,
  Send,
  Trash2,
  Unlock,
} from "lucide-react";
import { duration, fmt, subtitles } from "./model.ts";
import { playable, put, get, remove } from "./store.ts";
import { original, render } from "./render.ts";
import type { Project, Publication, Share, Discussion } from "./contracts.ts";
import {
  Modal,
  Icon,
  Logo,
  Theme,
  CopyText,
  Notice,
  errorText,
  useEscapeError,
} from "./ui.tsx";
class HttpError extends Error {
  status = 0;
}
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
  offset?: number,
): Promise<T> {
  const blob = body instanceof Blob;
  const response = await fetch("/api/" + path, {
    method,
    headers: {
      "X-Ownvero": "1",
      "Content-Type": blob ? "application/octet-stream" : "application/json",
      ...(offset != null ? { "Upload-Offset": String(offset) } : {}),
    },
    body: blob ? body : JSON.stringify(body),
    signal,
    redirect: "error",
  });
  const result = await response.json();
  if (!response.ok) {
    const err = new HttpError(result.error || "Request failed");
    err.status = response.status;
    throw err;
  }
  return result;
}
const href = (token: string) => location.origin + "/s/" + token;
const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
function Gate({ children }: { children: React.ReactNode }) {
  const { error, run } = useEscapeError();
  const [key, set] = useState(""),
    [authorized, allow] = useState<boolean>();
  const status = async () =>
    allow((await api<{ authorized: boolean }>("session")).authorized);
  useEffect(() => {
    run(status);
  }, []);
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
              allow(true);
            });
          }}
        >
          <label>
            Publishing key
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
            Sign in to publish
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
type Upload = { id: string; file: Blob; title: string; updated: number };
async function send(
  p: Project,
  job: Upload,
  progress: (v: number) => void,
  signal: AbortSignal,
) {
  const url = "uploads/" + job.id;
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
        const part = job.file.slice(
          offset,
          offset + 4194304,
          "application/octet-stream",
        );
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
      const link = await api<Share>(url + "/complete", "POST", {}, signal);
      await remove("uploads", p.id);
      return link;
    } catch (e) {
      if (
        signal.aborted ||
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
  const [password, protect] = useState(""),
    [expiry, expire] = useState(0),
    [download, enable] = useState(false),
    [captions, include] = useState(false);
  const [link, success] = useState<Share>(),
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
  function publish() {
    const { signal } = (controller.current = new AbortController());
    run(async () => {
      try {
        progress(0);
        let job = pending;
        if (!job) {
          setStage("Preparing video");
          const file = original(p)
            ? await playable(p.sources[0])
            : await render(
                p,
                MediaRecorder.isTypeSupported("video/webm") ? "WebM" : "MP4",
                signal,
                progress,
              );
          const meta: Publication = {
            title: p.title,
            mime: file.type,
            size: file.size,
            duration: duration(p.edit.clips),
            password,
            expiresIn: expiry,
            download,
            cues: captions ? p.edit.cues : [],
          };
          const { id } = await api<{ id: string }>(
            "uploads",
            "POST",
            meta,
            signal,
          );
          job = { id, file, title: p.title, updated: p.updated };
          try {
            await put("uploads", p.id, job);
          } catch (e) {
            await api("uploads/" + id, "DELETE").catch(() => {});
            throw e;
          }
          queue(job);
        }
        progress(0);
        setStage("Uploading");
        success(await send(p, job, progress, signal));
        queue(undefined);
      } finally {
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
      <Gate>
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
              <p>Keep this tab visible until complete.</p>
              <button onClick={cancel}>Stop and close</button>
            </>
          ) : pending ? (
            <>
              <p>
                Resume the previous upload of “{pending.title}” with its
                original edits and access settings.
              </p>
              {pending.updated !== p.updated ? (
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
                      if (!(
                        e instanceof HttpError && [404, 409].includes(e.status)
                      ))
                        throw e;
                    }
                    await remove("uploads", p.id);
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
                to <b>{location.host}</b>. Anyone with the link{" "}
                {password ? "and password " : ""}can watch and comment.
              </p>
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
  return (
    <Gate>
      <LinkList />
    </Gate>
  );
}
function LinkList() {
  const [links, set] = useState<Share[]>();
  const { error, run } = useEscapeError();
  const refresh = async () => set(await api<Share[]>("shares"));
  useEffect(() => {
    run(refresh);
  }, []);
  return (
    <div className="stack">
      <Notice error={error} />
      {local && <p>Links from this server work on this device.</p>}
      {links?.length === 0 && (
        <div className="empty">
          <Link2 />
          <h3>No shared links</h3>
          <p>Open a video in Studio and choose Share to publish it here.</p>
        </div>
      )}
      {links?.map((link) => (
        <div key={link.token} className="listItem">
          <div className="grow">
            <a href={href(link.token)} target="_blank" rel="noreferrer">
              {link.title} <ArrowUpRight />
            </a>
            <p>
              {fmt(link.duration)} · {link.views} opens{" "}
              {link.expiresAt
                ? " · Expires " + new Date(link.expiresAt).toLocaleString()
                : ""}
            </p>
          </div>
          <CopyText value={href(link.token)} />
          <Icon
            label="Revoke link"
            onClick={() =>
              run(async () => {
                if (
                  confirm(
                    "Revoke this link and remove the shared copy and comments?",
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
      ))}
      {!local && (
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
export function Viewer({ token }: { token: string }) {
  const path = "shares/" + token;
  const [share, set] = useState<Share>(),
    [locked, lock] = useState(false),
    [password, pass] = useState(""),
    [time, clock] = useState(0);
  const [comments, update] = useState<Discussion[]>([]),
    [name, author] = useState(""),
    [message, body] = useState(""),
    [parent, reply] = useState(""),
    [owner, manage] = useState(false);
  const [q, search] = useState(""),
    [track, caption] = useState(""),
    [tab, select] = useState("Comments");
  const { error, run } = useEscapeError();
  const video = useRef<HTMLVideoElement>(null);
  const refresh = async () =>
    update(await api<Discussion[]>(path + "/comments"));
  async function open() {
    try {
      const s = await api<Share>(path);
      set(s);
      lock(false);
      pass("");
      document.title = s.title + " · Ownvero";
      await refresh();
      if ((await api<{ authorized: boolean }>("session")).authorized)
        manage((await api<Share[]>("shares")).some((v) => v.token === token));
    } catch (e) {
      if (e instanceof HttpError && e.status === 401) lock(true);
      else throw e;
    }
  }
  useEffect(() => {
    run(open);
  }, []);
  useEffect(() => {
    if (!share) return;
    const url = URL.createObjectURL(
      new Blob([subtitles(share.cues)], { type: "text/vtt" }),
    );
    caption(url);
    return () => URL.revokeObjectURL(url);
  }, [share]);
  function jump(time: number) {
    video.current!.currentTime = time;
  }
  function comment(c: Discussion) {
    return (
      <div className={"comment " + (c.parent ? "reply" : "")} key={c.id}>
        <div className="row">
          <strong>{c.author}</strong>
          <button onClick={() => jump(c.time)}>{fmt(c.time, true)}</button>
          {c.resolved && <Check aria-label="Resolved" />}
        </div>
        <p>{c.body}</p>
        {!c.parent && (
          <div className="row">
            <button className="text" onClick={() => reply(c.id)}>
              Reply
            </button>
            {owner && (
              <button
                className="text"
                onClick={() =>
                  run(async () => {
                    await api(path + "/comments/" + c.id, "PATCH", {
                      resolved: !c.resolved,
                    });
                    await refresh();
                  })
                }
              >
                {c.resolved ? "Reopen" : "Resolve"}
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="viewer">
      <header className="between">
        <Logo />
        <Theme />
      </header>
      <main>
        <Notice error={error} />
        {locked ? (
          <form
            className="unlock stack"
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                await api(path + "/unlock", "POST", { password });
                await open();
              });
            }}
          >
            <Lock />
            <h2>Private video</h2>
            <label>
              Password
              <input
                type="password"
                required
                value={password}
                onChange={(e) => pass(e.target.value)}
              />
            </label>
            <button className="primary">Unlock video</button>
          </form>
        ) : share ? (
          <div className="watch">
            <section>
              <video
                playsInline
                controls
                ref={video}
                src={"/api/" + path + "/media"}
                controlsList={share.download ? "" : "nodownload"}
                onLoadedMetadata={() => {
                  const t = Number(
                    new URLSearchParams(location.search).get("t"),
                  );
                  if (t > 0 && t < share.duration) jump(t);
                }}
                onTimeUpdate={(e) => clock(e.currentTarget.currentTime)}
              >
                {track && share.cues.length > 0 && (
                  <track
                    kind="captions"
                    srcLang="und"
                    label="Transcript"
                    src={track}
                    default
                  />
                )}
              </video>
              <h1>{share.title}</h1>
              <div className="row wrap">
                <CopyText
                  title={"Link at " + fmt(time)}
                  value={href(token) + "?t=" + time.toFixed(2)}
                />
                {share.download && (
                  <a
                    className="button"
                    download
                    href={"/api/" + path + "/media?download=1"}
                  >
                    <Download />
                    Download
                  </a>
                )}
              </div>
            </section>
            <aside className="stack">
              <div className="tabs">
                {["Comments", ...(share.cues.length ? ["Transcript"] : [])].map(
                  (t) => (
                    <button
                      key={t}
                      aria-pressed={tab === t}
                      onClick={() => select(t)}
                    >
                      {t}
                    </button>
                  ),
                )}
              </div>
              {tab === "Comments" ? (
                <>
                  <form
                    className="stack"
                    onSubmit={(e) => {
                      e.preventDefault();
                      run(async () => {
                        await api(path + "/comments", "POST", {
                          author: name,
                          body: message,
                          time,
                          ...(parent ? { parent } : {}),
                        });
                        body("");
                        reply("");
                        await refresh();
                      });
                    }}
                  >
                    {parent && (
                      <button type="button" onClick={() => reply("")}>
                        Cancel reply to{" "}
                        {comments.find((c) => c.id === parent)?.author}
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
                      aria-label="Comment"
                      required
                      placeholder="Leave a comment…"
                      value={message}
                      maxLength={2000}
                      onChange={(e) => body(e.target.value)}
                    />
                    <div className="between">
                      <span>
                        <MessageCircle /> {fmt(time, true)}
                      </span>
                      <button className="primary">
                        <Send />
                        {parent ? "Reply" : "Comment"}
                      </button>
                    </div>
                  </form>
                  <div className="between">
                    <small>Guest names are unverified</small>
                    <button className="text" onClick={() => run(refresh)}>
                      Refresh
                    </button>
                  </div>
                  {comments
                    .filter((c) => !c.parent)
                    .map((c) => (
                      <div key={c.id}>
                        {comment(c)}
                        {comments.filter((v) => v.parent === c.id).map(comment)}
                      </div>
                    ))}
                </>
              ) : (
                <>
                  <input
                    aria-label="Search transcript"
                    placeholder="Find a phrase"
                    value={q}
                    onChange={(e) => search(e.target.value)}
                  />
                  {share.cues
                    .filter((c) =>
                      c.text.toLowerCase().includes(q.toLowerCase()),
                    )
                    .map((c, i) => (
                      <button
                        className="cue"
                        key={i}
                        aria-current={time >= c.start && time < c.end}
                        onClick={() => jump(c.start)}
                      >
                        {fmt(c.start)} {c.text}
                      </button>
                    ))}
                </>
              )}
            </aside>
          </div>
        ) : (
          !error && <p>Opening video…</p>
        )}
      </main>
    </div>
  );
}
