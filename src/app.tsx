import "./styles.css";
import { createRoot } from "react-dom/client";
import { ExportJobs } from "./exportJobs.tsx";
import { nativeStudio } from "./runtime.ts";
import { useState, useEffect, useRef } from "react";
import {
  Archive,
  ArchiveRestore,
  ArrowUpRight,
  BookOpen,
  Check,
  CheckSquare,
  ChevronRight,
  CircleHelp,
  Film,
  Folder,
  FolderInput,
  FolderPlus,
  HardDrive,
  Hash,
  LayoutGrid,
  LibraryBig,
  Link2,
  List,
  LockKeyhole,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Search,
  Star,
  Trash2,
  Upload,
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
  errorText,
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
  organize,
  get,
  foldersKey,
} from "./store.ts";
import type { Pending, Folder as Collection } from "./store.ts";
import { bytes, duration, fmt, project, id } from "./model.ts";
import { lessons, practice, walkthrough } from "./lessons.ts";
import { forgetLive, resumeLive } from "./liveUpload.ts";
import "./workspace.css";
const pages = [
  "Library",
  "Starred",
  ...(extension ? [] : ["Shared links"]),
  "Archive",
  "Bin",
];
const icons = [
  LibraryBig,
  Star,
  ...(extension ? [] : [Link2]),
  Archive,
  Trash2,
];
const day = (t: number) =>
  new Date(t).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
function App() {
  const [tour, launch] = useState(false);
  const [projects, set] = useState<Project[]>([]),
    [pending, interrupted] = useState<Pending[]>([]),
    [folders, setFolders] = useState<Collection[]>([]);
  const [page, go] = useState("Library"),
    [current, open] = useState<Project>(),
    [list, view] = useState(localStorage.getItem("view") === "list"),
    [sort, order] = useState("Last edited");
  const [query, search] = useState(""),
    [panel, show] = useState(""),
    [term, find] = useState(""),
    [busy, wait] = useState(""),
    [hover, drag] = useState(false);
  const [selection, choose] = useState<string[]>([]),
    [selecting, bulk] = useState(false),
    [value, entry] = useState(""),
    [activeIndex, highlight] = useState(0);
  const { error, run } = useEscapeError();
  const file = useRef<HTMLInputElement>(null),
    palette = useRef<HTMLDivElement>(null);
  const active = projects.filter((p) => !p.trashed && !p.archived);
  const tags = [...new Set(active.flatMap((p) => p.tags))].sort();
  const folder = folders.find((f) => f.id === page);
  const library = page === "Library",
    inBin = page === "Bin",
    examples = page === "Practice projects";
  const selected = projects.filter((p) => selection.includes(p.id));
  const shares = page === "Shared links";
  function clear() {
    choose([]);
    bulk(false);
    show("");
  }
  function refresh() {
    run(async () => {
      const [items, dirs, rows] = await Promise.all([
        all<Project>("projects"),
        get<Collection[]>("history", foldersKey),
        all<Pending>("pending"),
      ]);
      set(items);
      setFolders(dirs ?? []);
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
  function command() {
    find("");
    highlight(0);
    show("Commands");
  }
  useEffect(() => {
    if (current || busy) return;
    refresh();
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open],.activeCapture")) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        command();
      }
      if (e.key === "Escape") clear();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("focus", refresh);
    };
  }, [current, busy]);
  // Opt-in staging continues after a reload or when the network returns.
  useEffect(() => {
    if (extension) return;
    const resume = () => void resumeLive().catch(() => {});
    resume();
    window.addEventListener("online", resume);
    return () => window.removeEventListener("online", resume);
  }, []);
  useEffect(() => {
    palette.current
      ?.querySelectorAll("button")
      [activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, term]);
  useEffect(() => {
    if (panel === "Commands") palette.current?.querySelector("input")?.focus();
    else if (
      panel === "Recording options" ||
      panel.toLowerCase().endsWith("folder")
    ) {
      const field =
        document.querySelector<HTMLInputElement>("dialog[open] input");
      field?.focus();
      field?.select();
    }
  }, [panel]);
  function navigate(n: string) {
    search("");
    go(n);
    clear();
  }
  function importFiles(files: File[]) {
    if (
      busy ||
      !files.length ||
      document.querySelector("dialog[open],.activeCapture")
    )
      return;
    run(async () => {
      const failures: string[] = [];
      try {
        for (const [i, f] of files.entries()) {
          wait("Importing " + (i + 1) + " of " + files.length);
          try {
            const p = f.name.toLowerCase().endsWith(".ownvero")
              ? await unpack(f)
              : project(await importSource(f));
            p.folder = folder?.id;
            await save(p);
            if (files.length === 1) open(p);
          } catch (e) {
            failures.push(f.name + " — " + errorText(e));
          }
        }
        if (files.length > 1) {
          navigate(folder?.id ?? "Library");
          refresh();
        }
        if (failures.length) throw Error(failures.join(" · "));
      } finally {
        wait("");
      }
    });
  }
  function change(rows: Project[], v: Partial<Project>) {
    run(async () => {
      await organize(rows.map((p) => ({ ...p, ...v })));
      clear();
      refresh();
    });
  }
  function lesson(n: number) {
    if (busy) return;
    wait("Opening practice project");
    run(async () => {
      try {
        const p = n === 3 ? await walkthrough() : await practice(n);
        launch(n === 3);
        navigate("Library");
        open(p);
      } finally {
        wait("");
      }
    });
  }
  function createFolder() {
    entry("");
    show(panel === "Move recordings" ? "Move to new folder" : "New folder");
  }
  function editFolder() {
    run(async () => {
      if (
        !value.trim() ||
        folders.some(
          (f) =>
            f.name.toLowerCase() === value.trim().toLowerCase() &&
            (panel !== "Rename folder" || f.id !== page),
        )
      )
        throw Error("Use a unique folder name.");
      const row = {
        id: panel === "Rename folder" ? page : id(),
        name: value.trim(),
      };
      const list =
        panel === "Rename folder"
          ? folders.map((f) => (f.id === page ? row : f))
          : [...folders, row];
      await organize(
        (panel === "Move to new folder" ? selected : []).map((p) => ({
          ...p,
          folder: row.id,
          archived: false,
        })),
        list,
      );
      setFolders(list);
      refresh();
      navigate(row.id);
    });
  }
  function removeFolder() {
    if (!confirm("Remove this folder? Recordings will stay in your library."))
      return;
    run(async () => {
      await organize(
        projects
          .filter((p) => p.folder === page)
          .map((p) => ({ ...p, folder: undefined })),
        folders.filter((f) => f.id !== page),
      );
      navigate("Library");
      refresh();
    });
  }
  const filtered = projects
    .filter(
      (p) =>
        (inBin
          ? p.trashed
          : !p.trashed && !!p.archived === (page === "Archive")) &&
        (!folder || p.folder === page) &&
        (page !== "Starred" || p.favorite) &&
        (!page.startsWith("#") || p.tags.includes(page.slice(1))) &&
        [
          p.title,
          p.notes,
          ...p.tags,
          ...p.edit.cues.map((c) => c.text),
          ...(p.edit.chapters ?? []).flatMap((c) => [c.title, c.detail || ""]),
        ]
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
  if (current)
    return (
      <Studio
        initial={current}
        smart={tour}
        back={() => {
          clear();
          launch(false);
          open(undefined);
        }}
      />
    );
  const actions = [
    ...pages
      .concat("Practice projects")
      .map((n) => ({ name: n, act: () => navigate(n) })),
    { name: "Try Smart edit", act: () => lesson(3) },
    { name: "Import files", act: () => file.current?.click() },
    { name: "New folder", act: createFolder },
    ...folders.map((f) => ({ name: f.name, act: () => navigate(f.id) })),
    ...active.map((p) => ({ name: p.title, act: () => open(p) })),
  ].filter((a) => a.name.toLowerCase().includes(term.toLowerCase()));
  const execute = (i: number) => {
    if (actions[i]) {
      show("");
      actions[i].act();
    }
  };
  const lessonCards = (
    <section className="examples" aria-label="Practice projects">
      {!examples && (
        <div className="between">
          <h2>Explore Studio</h2>
          <small>Editable practice projects</small>
        </div>
      )}
      <div className="examplesGrid">
        {lessons.map((l, i) => (
          <button
            key={l.name}
            className="lesson"
            disabled={!!busy}
            onClick={() => lesson(i)}
          >
            <div className="sample">
              <img src={"/lesson-" + i + ".webp"} alt="" />
              <span>
                <ArrowUpRight />
              </span>
            </div>
            <div className="between">
              <strong>{l.title}</strong>
              <small>0:08</small>
            </div>
          </button>
        ))}
      </div>
    </section>
  );
  return (
    <div
      className="shell"
      inert={!!busy}
      aria-busy={!!busy}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          drag(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) drag(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        drag(false);
        importFiles([...e.dataTransfer.files]);
      }}
    >
      <input
        multiple
        hidden
        type="file"
        accept="video/*,audio/*,.ownvero"
        ref={file}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          importFiles(files);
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
                aria-label={n}
                aria-current={page === n ? "page" : undefined}
                onClick={() => navigate(n)}
              >
                <Glyph />
                {n}
                {n === "Library" && <span>{active.length}</span>}
              </button>
            );
          })}
        </nav>
        <div className="directory">
          <div className="between">
            <h3>Folders</h3>
            <Icon label="New folder" onClick={createFolder}>
              <Plus />
            </Icon>
          </div>
          <nav aria-label="Local folders">
            {folders.map((f) => (
              <button
                key={f.id}
                aria-current={page === f.id ? "page" : undefined}
                onClick={() => navigate(f.id)}
              >
                <Folder />
                <b>{f.name}</b>
                <span>{active.filter((p) => p.folder === f.id).length}</span>
              </button>
            ))}
          </nav>
          {!folders.length && (
            <button className="create" onClick={createFolder}>
              <FolderPlus />
              Create folder
            </button>
          )}
          {!!tags.length && (
            <nav className="tags" aria-label="Tags">
              <h3>Tags</h3>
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
        </div>
        <div className="grow" />
        <button
          className="learn"
          aria-current={examples ? "page" : undefined}
          onClick={() => navigate("Practice projects")}
        >
          <BookOpen />
          Practice projects
        </button>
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
          <button
            className="command"
            aria-label="Quick actions"
            onClick={command}
          >
            <Search />
            Quick actions{" "}
            <kbd>
              {/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}
            </kbd>
          </button>
          <div className="row">
            <button className="private" onClick={() => show("Help")}>
              <LockKeyhole />
              Local storage
            </button>
            <Theme />
            <Icon label="Help and shortcuts" onClick={() => show("Help")}>
              <CircleHelp />
            </Icon>
          </div>
        </header>
        <main>
          <div className="between heading">
            <div className="row">
              <h1>{folder?.name ?? page}</h1>
              {folder && (
                <>
                  <Icon
                    label="Rename folder"
                    onClick={() => {
                      entry(folder.name);
                      show("Rename folder");
                    }}
                  >
                    <Pencil />
                  </Icon>
                  <Icon label="Remove folder" onClick={removeFolder}>
                    <Trash2 />
                  </Icon>
                </>
              )}
            </div>
            <div className="row">
              <Icon
                label="Create a folder"
                className="smallFolder"
                onClick={createFolder}
              >
                <FolderPlus />
              </Icon>
              {!shares && !examples && (
                <button disabled={!!busy} onClick={() => file.current?.click()}>
                  <Upload />
                  Import
                </button>
              )}
            </div>
          </div>
          {!!folders.length && !shares && !examples && (
            <select
              className="mobileFolder"
              aria-label="Browse folders"
              value={folder?.id ?? ""}
              onChange={(e) => navigate(e.target.value || "Library")}
            >
              <option value="">All folders</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          )}
          {!panel && <Notice error={error} />}
          {busy && (
            <p role="status" className="loading">
              {busy}…
            </p>
          )}
          {library && (
            <Recorder
              complete={open}
              refresh={refresh}
              tour={() => lesson(3)}
            />
          )}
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
                        void forgetLive([s.id]).catch(() => {});
                        refresh();
                      }
                    })
                  }
                >
                  <Trash2 />
                </Icon>
              </div>
            ))}
          {shares ? (
            <Links />
          ) : examples ? (
            <>
              <p>
                Open a copy to practise with a real timeline. Changes stay in
                your library.
              </p>
              {lessonCards}
            </>
          ) : (
            <>
              {library && !active.length && !query ? (
                <>
                  {lessonCards}
                  <button
                    className="dropCompact"
                    onClick={() => file.current?.click()}
                  >
                    <Upload />
                    Drop videos here or <strong>browse files</strong>
                  </button>
                </>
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
                      <Icon
                        label="Select recordings"
                        aria-pressed={selecting}
                        onClick={() => {
                          choose([]);
                          bulk(!selecting);
                        }}
                      >
                        <CheckSquare />
                      </Icon>
                      <div className="tabs">
                        {[false, true].map((v) => (
                          <Icon
                            key={String(v)}
                            label={v ? "List view" : "Grid view"}
                            aria-pressed={list === v}
                            onClick={() => {
                              view(v);
                              localStorage.setItem("view", v ? "list" : "grid");
                            }}
                          >
                            {v ? <List /> : <LayoutGrid />}
                          </Icon>
                        ))}
                      </div>
                    </div>
                  </div>
                  {selecting && (
                    <div className="row wrap choices">
                      <button onClick={() => choose(filtered.map((p) => p.id))}>
                        Select all
                      </button>
                      <b>{selected.length} selected</b>
                      <div className="grow" />
                      {inBin ? (
                        <button
                          disabled={!selection.length}
                          onClick={() => change(selected, { trashed: false })}
                        >
                          Restore selected
                        </button>
                      ) : (
                        <>
                          <button
                            disabled={!selection.length}
                            onClick={() => show("Move recordings")}
                          >
                            <FolderInput />
                            Move
                          </button>
                          <button
                            disabled={!selection.length}
                            onClick={() =>
                              change(selected, { archived: page !== "Archive" })
                            }
                          >
                            {page === "Archive"
                              ? "Unarchive"
                              : "Archive selected"}
                          </button>
                          <button
                            disabled={!selection.length}
                            onClick={() => change(selected, { trashed: true })}
                          >
                            Move to bin
                          </button>
                        </>
                      )}
                      <Icon label="Cancel selection" onClick={clear}>
                        <X />
                      </Icon>
                    </div>
                  )}
                  {!filtered.length ? (
                    <div className="empty">
                      <div className="emptyIcon">
                        <Film />
                      </div>
                      <h3>
                        {query
                          ? "No matching recordings"
                          : folder
                            ? "This folder is empty"
                            : page === "Starred"
                              ? "No starred recordings"
                              : inBin
                                ? "Your bin is empty"
                                : page === "Archive"
                                  ? "Nothing archived"
                                  : "No matching recordings"}
                      </h3>
                      <p>
                        {query
                          ? "Try a different title, tag or transcript phrase."
                          : folder
                            ? "Import a video or move one here from your library."
                            : inBin
                              ? "Videos you move to the bin can be restored here."
                              : "Manage recordings from the library."}
                      </p>
                    </div>
                  ) : (
                    <div className={"collection " + (list ? "list" : "")}>
                      {filtered.map((p) => (
                        <article className="card" key={p.id}>
                          <button
                            className="open"
                            disabled={p.trashed && !selecting}
                            onClick={() =>
                              selecting
                                ? choose(
                                    selection.includes(p.id)
                                      ? selection.filter((v) => v !== p.id)
                                      : [...selection, p.id],
                                  )
                                : open(p)
                            }
                            aria-pressed={
                              selecting ? selection.includes(p.id) : undefined
                            }
                          >
                            <div className="thumb">
                              <Poster source={p.edit.clips[0].source} />
                              <time>{fmt(duration(p.edit.clips))}</time>
                              {selecting ? (
                                <div className="selectBox">
                                  {selection.includes(p.id) && <Check />}
                                </div>
                              ) : (
                                !p.trashed && (
                                  <div className="openArrow">
                                    <Play fill="currentColor" />
                                  </div>
                                )
                              )}
                            </div>
                            <div>
                              <h3>{p.title}</h3>
                              <p>
                                {day(p.updated)}{" "}
                                {p.tags.length ? " · " + p.tags.join(", ") : ""}
                              </p>
                            </div>
                          </button>
                          {!selecting && (
                            <div className="row actions">
                              {inBin ? (
                                <>
                                  <Icon
                                    label="Restore"
                                    onClick={() =>
                                      change([p], { trashed: false })
                                    }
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
                                          void forgetLive(
                                            p.sources.map((s) => s.id),
                                          ).catch(() => {});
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
                                      change([p], { favorite: !p.favorite })
                                    }
                                  >
                                    <Star
                                      fill={
                                        p.favorite ? "currentColor" : "none"
                                      }
                                    />
                                  </Icon>
                                  <Icon
                                    label="Recording options"
                                    onClick={() => {
                                      choose([p.id]);
                                      entry(p.title);
                                      show("Recording options");
                                    }}
                                  >
                                    <MoreHorizontal />
                                  </Icon>
                                  <Icon
                                    className="binAction"
                                    label="Move to bin"
                                    onClick={() =>
                                      change([p], { trashed: true })
                                    }
                                  >
                                    <Trash2 />
                                  </Icon>
                                </>
                              )}
                            </div>
                          )}
                        </article>
                      ))}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </main>
      </div>
      {panel === "Recording options" && selected[0] && (
        <Modal title={panel} close={clear}>
          <div className="stack">
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                change(selected, { title: value.trim() });
              }}
            >
              <input
                aria-label="Recording name"
                maxLength={140}
                value={value}
                onChange={(e) => entry(e.target.value)}
              />
              <button disabled={!value.trim()}>Rename</button>
            </form>
            <button onClick={() => show("Move recordings")}>
              <FolderInput />
              Move to folder
            </button>
            <button
              onClick={() =>
                change(selected, { archived: !selected[0].archived })
              }
            >
              <Archive />
              {selected[0].archived ? "Unarchive" : "Archive recording"}
            </button>
            <button onClick={() => change(selected, { trashed: true })}>
              <Trash2 />
              Move to bin
            </button>
          </div>
        </Modal>
      )}
      {panel === "Move recordings" && (
        <Modal title={panel} close={clear}>
          <div className="stack tight">
            <button
              className="action"
              onClick={() => change(selected, { folder: undefined })}
            >
              Library root
              <ChevronRight />
            </button>
            {folders.map((f) => (
              <button
                key={f.id}
                className="action"
                onClick={() =>
                  change(selected, { folder: f.id, archived: false })
                }
              >
                {f.name}
                <ChevronRight />
              </button>
            ))}
            <button onClick={createFolder}>
              <FolderPlus />
              Move into a new folder
            </button>
          </div>
        </Modal>
      )}
      {["New folder", "Rename folder", "Move to new folder"].includes(
        panel,
      ) && (
        <Modal title={panel} close={clear}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              editFolder();
            }}
          >
            <Notice error={error} />
            <label>
              Folder name
              <input
                required
                autoFocus
                maxLength={55}
                value={value}
                onChange={(e) => entry(e.target.value)}
              />
            </label>
            <button className="primary" disabled={!value.trim()}>
              {panel === "Rename folder" ? "Save name" : "Create folder"}
            </button>
          </form>
        </Modal>
      )}
      {panel === "Commands" && (
        <Modal title="Quick actions" close={clear}>
          <div className="stack tight" ref={palette}>
            <input
              aria-label="Find action"
              autoFocus
              value={term}
              placeholder="Go to a page, folder or project"
              onChange={(e) => {
                find(e.target.value);
                highlight(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  execute(activeIndex);
                }
                if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                  e.preventDefault();
                  highlight(
                    (activeIndex +
                      (e.key === "ArrowUp" ? -1 : 1) +
                      actions.length) %
                      (actions.length || 1),
                  );
                }
              }}
            />
            {!actions.length && <p>No actions match your search.</p>}
            {actions.map((a, i) => (
              <button
                key={i}
                className="action"
                aria-current={i === activeIndex}
                onClick={() => execute(i)}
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
              ["Mark a chapter while recording", "Alt B"],
              ["Mark a chapter in Studio", "M"],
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
  token ? (
    <Viewer token={token} />
  ) : (
    <>
      <App />
      {!nativeStudio && <ExportJobs />}
    </>
  ),
);
if ("serviceWorker" in navigator && !extension && !token)
  void navigator.serviceWorker.register("/sw.js").catch(() => {});
