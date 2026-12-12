import { createRoot } from "react-dom/client";
import { useState, useEffect, useRef } from "react";
import {
  ArchiveRestore,
  ArrowDownAZ,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  CloudOff,
  Command,
  Film,
  FolderOpen,
  HardDrive,
  Hash,
  LayoutGrid,
  LibraryBig,
  Link2,
  List,
  Monitor,
  Search,
  ShieldCheck,
  Star,
  Trash2,
  Upload,
  Video,
  X,
} from "lucide-react";
import type { Project } from "./contracts.ts";
import { Studio } from "./studio.tsx";
import { Viewer, Links } from "./share.tsx";
import { Recorder } from "./recorder.tsx";
import {
  Modal,
  Logo,
  Icon,
  Notice,
  Poster,
  Theme,
  extension,
  useEscapeError,
} from "./ui.tsx";
import {
  all,
  importSource,
  save,
  finish,
  unpack,
  erase,
  discard,
  media,
  download,
} from "./store.ts";
import type { Pending } from "./store.ts";
import { bytes, duration, fmt, project } from "./model.ts";
import "./styles.css";
const pages = [
  "Library",
  "Starred",
  ...(extension ? [] : ["Shared links"]),
  "Bin",
];
const icons = [LibraryBig, Star, ...(extension ? [] : [Link2]), Trash2];
const day = (t: number) =>
  new Date(t).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
function App() {
  const [projects, set] = useState<Project[]>([]),
    [pending, interrupted] = useState<Pending[]>([]);
  const [page, go] = useState("Library"),
    [current, open] = useState<Project>(),
    [list, view] = useState(false),
    [sort, order] = useState("Last edited");
  const [query, search] = useState(""),
    [panel, show] = useState(""),
    [term, find] = useState(""),
    [busy, wait] = useState(false),
    [hover, drag] = useState(false);
  const { error, run } = useEscapeError();
  const file = useRef<HTMLInputElement>(null);
  const tags = [
    ...new Set(projects.filter((p) => !p.trashed).flatMap((p) => p.tags)),
  ].sort();
  const library = page === "Library";
  function refresh() {
    run(async () => {
      set(await all<Project>("projects"));
      const rows = await all<Pending>("pending");
      const locks = await navigator.locks?.query().catch(() => null);
      interrupted(
        rows.filter((v) =>
          locks?.held
            ? !locks.held.some((l) => l.name === "ownvero-take-" + v.source.id)
            : Date.now() - v.updated > 30000,
        ),
      );
    });
  }
  useEffect(() => {
    if (current) return;
    refresh();
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open],.activeCapture")) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        find("");
        show("Commands");
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("focus", refresh);
    };
  }, [current]);
  function navigate(n: string) {
    search("");
    go(n);
    show("");
  }
  function importFile(f: File) {
    if (busy || document.querySelector(".activeCapture")) return;
    wait(true);
    run(async () => {
      try {
        if (f.name.toLowerCase().endsWith(".ownvero")) open(await unpack(f));
        else {
          const p = project(await importSource(f));
          await save(p);
          open(p);
        }
      } finally {
        wait(false);
      }
    });
  }
  function change(p: Project, v: Partial<Project>) {
    run(async () => {
      await save({ ...p, ...v });
      refresh();
    });
  }
  const filtered = projects
    .filter(
      (p) =>
        (page === "Bin" ? p.trashed : !p.trashed) &&
        (page !== "Starred" || p.favorite) &&
        (!page.startsWith("#") || p.tags.includes(page.slice(1))) &&
        [p.title, p.notes, ...p.tags, ...p.edit.cues.map((c) => c.text)]
          .join(" ")
          .toLowerCase()
          .includes(query.toLowerCase()),
    )
    .sort((a, b) =>
      sort === "Last edited"
        ? b.updated - a.updated
        : sort === "Name"
          ? a.title.localeCompare(b.title)
          : duration(b.edit.clips) - duration(a.edit.clips),
    );
  if (current) return <Studio initial={current} back={() => open(undefined)} />;
  const actions = [
    ...pages.map((n) => ({ name: n, act: () => navigate(n) })),
    { name: "Import video or project", act: () => file.current?.click() },
    ...projects
      .filter((p) => !p.trashed)
      .map((p) => ({ name: p.title, act: () => open(p) })),
  ];
  return (
    <div
      className="shell"
      onDragOver={(e) => {
        e.preventDefault();
        drag(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) drag(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        drag(false);
        const f = e.dataTransfer.files[0];
        if (f) importFile(f);
      }}
    >
      <input
        hidden
        type="file"
        accept="video/*,audio/*,.ownvero"
        ref={file}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) importFile(f);
        }}
      />
      <aside className="sidebar">
        <Logo />
        <nav aria-label="Workspace">
          {pages.map((n, i) => {
            const Glyph = icons[i];
            return (
              <button
                key={n}
                aria-current={page === n ? "page" : undefined}
                onClick={() => navigate(n)}
              >
                <Glyph />
                {n}
                {n === "Library" && (
                  <span>{projects.filter((p) => !p.trashed).length}</span>
                )}
              </button>
            );
          })}
        </nav>
        {!!tags.length && (
          <nav className="tags" aria-label="Tags">
            <small>Tags</small>
            {tags.map((t) => (
              <button
                key={t}
                aria-current={page === "#" + t ? "page" : undefined}
                onClick={() => navigate("#" + t)}
              >
                <Hash />
                {t}
              </button>
            ))}
          </nav>
        )}
        <div className="grow" />
        <div className="storage">
          <HardDrive />
          <div>
            <strong>On this device</strong>
            <small>
              {bytes(
                projects
                  .flatMap((p) => p.sources)
                  .reduce((a, b) => a + b.bytes, 0),
              )}{" "}
              of recordings
            </small>
          </div>
        </div>
      </aside>
      <div className="workspace">
        <header className="between">
          <div className="row">
            <button
              className="command"
              onClick={() => {
                find("");
                show("Commands");
              }}
            >
              <Command />
              Quick actions <kbd>⌘ K</kbd>
            </button>
          </div>
          <div className="row">
            <Theme />
            <Icon label="Help and shortcuts" onClick={() => show("Help")}>
              <CircleHelp />
            </Icon>
          </div>
        </header>
        <main>
          <div className="between heading">
            <h1>{page}</h1>
            <button disabled={busy} onClick={() => file.current?.click()}>
              <Upload />
              {busy ? "Importing…" : "Import"}
            </button>
          </div>
          <Notice error={error} />
          {library && <Recorder complete={open} refresh={refresh} />}
          {library &&
            pending.map(({ source: s }) => (
              <div className="listItem wrap" key={s.id}>
                <div className="grow">
                  <strong>Interrupted recording</strong>
                  <p>
                    {s.name} · {bytes(s.bytes)}
                  </p>
                </div>
                <button onClick={() => run(async () => open(await finish(s)))}>
                  Recover
                </button>
                <button
                  onClick={() =>
                    run(async () =>
                      download(
                        await media(s),
                        s.name + (s.mime.includes("mp4") ? ".mp4" : ".webm"),
                      ),
                    )
                  }
                >
                  Save fragments
                </button>
                <Icon
                  label="Discard fragments"
                  onClick={() =>
                    run(async () => {
                      if (
                        confirm("Permanently delete these local fragments?")
                      ) {
                        await discard(s);
                        refresh();
                      }
                    })
                  }
                >
                  <Trash2 />
                </Icon>
              </div>
            ))}
          {page === "Shared links" ? (
            <Links />
          ) : (
            <>
              <div className="between sectionTitle">
                {library && <h2>Recordings</h2>}
                <div className="row filters">
                  <label className="filter">
                    <Search />
                    <input
                      aria-label="Search recordings"
                      placeholder="Search recordings"
                      value={query}
                      onChange={(e) => search(e.target.value)}
                    />
                  </label>
                  <select
                    aria-label="Sort recordings"
                    value={sort}
                    onChange={(e) => order(e.target.value)}
                  >
                    <option>Last edited</option>
                    <option>Name</option>
                    <option>Duration</option>
                  </select>
                  <div className="tabs">
                    <Icon
                      label="Grid view"
                      aria-pressed={!list}
                      onClick={() => view(false)}
                    >
                      <LayoutGrid />
                    </Icon>
                    <Icon
                      label="List view"
                      aria-pressed={list}
                      onClick={() => view(true)}
                    >
                      <List />
                    </Icon>
                  </div>
                </div>
              </div>
              {!filtered.length ? (
                <div className="empty">
                  <div className="emptyIcon">
                    <Film />
                  </div>
                  <h3>
                    {query
                      ? "No matching recordings"
                      : library
                        ? "Your library is empty"
                        : page === "Starred"
                          ? "No starred recordings"
                          : page === "Bin"
                            ? "Your bin is empty"
                            : "No recordings with this tag"}
                  </h3>
                  <p>
                    {query
                      ? "Try a different title, tag or transcript phrase."
                      : library
                        ? "Record your first video or drag a file here."
                        : page === "Starred"
                          ? "Use the star on a recording to keep it here."
                          : "Move a video here from your library."}
                  </p>
                  {library && !query && (
                    <button
                      className="text"
                      onClick={() => file.current?.click()}
                    >
                      Import a file
                      <ChevronRight />
                    </button>
                  )}
                </div>
              ) : (
                <div className={"collection " + (list ? "list" : "")}>
                  {filtered.map((p) => (
                    <article className="card" key={p.id}>
                      <button
                        className="open"
                        disabled={p.trashed}
                        onClick={() => open(p)}
                      >
                        <div className="thumb">
                          <Poster source={p.edit.clips[0].source} />
                          <time>{fmt(duration(p.edit.clips))}</time>
                        </div>
                        <div>
                          <h3>{p.title}</h3>
                          <p>
                            {day(p.updated)}
                            {p.tags.length ? " · " + p.tags.join(", ") : ""}
                          </p>
                        </div>
                      </button>
                      <div className="row actions">
                        {p.trashed ? (
                          <>
                            <Icon
                              label="Restore"
                              onClick={() => change(p, { trashed: false })}
                            >
                              <ArchiveRestore />
                            </Icon>
                            <Icon
                              label="Delete permanently"
                              onClick={() =>
                                run(async () => {
                                  if (
                                    confirm(
                                      "Permanently erase this project and local media? Shared links remain until revoked separately.",
                                    )
                                  ) {
                                    await erase(p);
                                    refresh();
                                  }
                                })
                              }
                            >
                              <Trash2 />
                            </Icon>
                          </>
                        ) : (
                          <>
                            <Icon
                              label="Star"
                              aria-pressed={p.favorite}
                              onClick={() =>
                                change(p, { favorite: !p.favorite })
                              }
                            >
                              <Star
                                fill={p.favorite ? "currentColor" : "none"}
                              />
                            </Icon>
                            <Icon
                              label="Move to bin"
                              onClick={() => change(p, { trashed: true })}
                            >
                              <Trash2 />
                            </Icon>
                          </>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </>
          )}
        </main>
      </div>
      {panel === "Commands" && (
        <Modal title="Quick actions" close={() => show("")}>
          <div className="stack tight">
            <input
              aria-label="Find action"
              placeholder="Go to a page or project"
              autoFocus
              value={term}
              onChange={(e) => find(e.target.value)}
            />
            {actions
              .filter((a) => a.name.toLowerCase().includes(term.toLowerCase()))
              .map((a, i) => (
                <button
                  className="action"
                  key={i}
                  onClick={() => {
                    show("");
                    a.act();
                  }}
                >
                  {a.name}
                  <ChevronRight />
                </button>
              ))}
          </div>
        </Modal>
      )}
      {panel === "Help" && (
        <Modal title="Help and shortcuts" close={() => show("")}>
          <div className="stack">
            <h3>Capture with permission</h3>
            <p>
              Choose a mode and inputs, get consent from participants, then
              start. Select a screen, window or tab in the system picker. Turn
              off notifications before sharing your screen.
            </p>
            <h3>Keep your originals safe</h3>
            <p>
              Recordings live in this browser profile. Clearing site data can
              erase them. Use Export → Editable project for a private backup.{" "}
              {extension
                ? "Import an exported video into the self-hosted app to publish."
                : "Only Share → Publish link sends video to this server."}
            </p>
            {[
              ["Quick actions", "⌘ / Ctrl K"],
              ["Pause or resume recording", "Alt P"],
              ["Stop recording", "Alt S"],
              ["Play or pause in Studio", "Space"],
              ["Split at playhead", "S"],
              ["Step through video", "← / →"],
              ["Undo", "⌘ / Ctrl Z"],
            ].map(([a, b]) => (
              <div key={a} className="between">
                {a}
                <kbd>{b}</kbd>
              </div>
            ))}
            <small>Shortcuts apply while this tab has focus.</small>
          </div>
        </Modal>
      )}
      {hover && (
        <div className="drop">Drop a video, audio file or Ownvero project</div>
      )}
    </div>
  );
}
const token = location.pathname.match(/^\/s\/([\w-]{32})\/?$/)?.[1];
document.documentElement.dataset.theme =
  localStorage.getItem("theme") || "light";
createRoot(document.getElementById("root")!).render(
  token ? <Viewer token={token} /> : <App />,
);
if ("serviceWorker" in navigator && !extension && !token)
  void navigator.serviceWorker.register("/sw.js").catch(() => {});
