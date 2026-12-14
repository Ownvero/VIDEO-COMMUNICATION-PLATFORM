import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BookmarkPlus,
  Mic,
  MicOff,
  Pause,
  PictureInPicture2,
  Play,
  Square,
  X,
} from "lucide-react";
import { Icon, extension } from "./ui.tsx";
import { fmt } from "./model.ts";
import type { Session } from "./capture.ts";

type RecorderWindow = Window & {
  documentPictureInPicture?: {
    requestWindow: (options: {
      width: number;
      height: number;
    }) => Promise<Window>;
  };
  chrome?: {
    runtime: {
      sendMessage: (message: string) => Promise<unknown>;
      onMessage: {
        addListener: (listener: Listener) => void;
        removeListener: (listener: Listener) => void;
      };
    };
    tabs: { getCurrent: () => Promise<{ id: number }> };
  };
};
type Listener = (
  message: string,
  sender: { tab?: unknown },
  respond: (value: unknown) => void,
) => void;
const host = window as RecorderWindow;

type Controls = {
  session: Session;
  time: number;
  paused: boolean;
  stopped: boolean;
  toggle: () => void;
  finish: () => void;
  mute: (source: Session["sounds"][number]) => void;
  mark: () => void;
  marks: number;
  warning: string;
};

// The media, encoder and journal stay in the recording tab. Closing this
// secondary document must never release a track or start another encoder.
export function FloatingControls({
  session,
  time,
  paused,
  stopped,
  toggle,
  finish,
  mute,
  mark,
  marks,
  warning,
}: Controls) {
  const [panel, setPanel] = useState<Window>();
  const [error, setError] = useState("");
  const [fallback, usePopup] = useState(false);
  const [opening, setOpening] = useState(false);
  const owner = useRef(true);
  const active = useRef<Window | null>(null);

  const mic = session.sounds.find((s) => s.name === "Microphone");
  const pip = host.documentPictureInPicture;

  useEffect(() => {
    owner.current = true;
    return () => {
      owner.current = false;
      active.current?.close();
      active.current = null;
    };
  }, []);
  useEffect(() => {
    if (!extension || !host.chrome?.runtime) return;
    const { runtime, tabs } = host.chrome;
    let id: number | undefined;
    const query: Listener = (message, sender, respond) => {
      if (message === "ownvero:query" && !sender.tab && id !== undefined)
        respond({ id, paused });
    };
    let live = true;
    const publish = () =>
      void runtime.sendMessage("ownvero:refresh").catch(() => {});
    void tabs
      .getCurrent()
      .then((tab) => {
        if (!live) return;
        id = tab.id;
        runtime.onMessage.addListener(query);
        publish();
      })
      .catch(() => {});
    return () => {
      live = false;
      runtime.onMessage.removeListener(query);
      publish();
    };
  }, [paused]);

  async function open() {
    if (panel && !panel.closed) return panel.close();
    if (opening || stopped) return;
    setOpening(true);
    setError("");
    const usePip = !!pip && !fallback;
    try {
      const child = usePip
        ? await pip.requestWindow({ width: 386, height: 120 })
        : window.open("", "_blank", "popup,width=386,height=160");
      if (!child) throw Error("Popup blocked");
      if (!owner.current) return child.close();
      active.current = child;
      child.addEventListener(
        "pagehide",
        () => {
          if (active.current !== child) return;
          active.current = null;
          setPanel(undefined);
        },
        { once: true },
      );
      const doc = child.document;
      doc.title = "Ownvero recorder";
      doc.documentElement.lang = "en";
      const style = doc.createElement("style");
      style.textContent = `
        * { box-sizing: border-box; }
        body { margin:0; color:#fafafa; background:#191921; font:14px system-ui,sans-serif; }
        main { padding:12px; display:grid; gap:10px; }
        header,section,button { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
        time { margin-right:auto; font-variant-numeric:tabular-nums; }
        strong:before { content:""; display:inline-block; background:#ff806e; width:8px; height:8px; margin-right:7px; border-radius:50%; }
        button { font:inherit; font-weight:550; color:inherit; background:#35353f; border:0; border-radius:10px; min-width:36px; min-height:36px; justify-content:center; cursor:pointer; }
        section button { flex:auto; padding:0 10px; min-height:42px; }
        section button:last-child { background:#bd321e; }
        button:hover { filter:brightness(1.2) }
        button:focus-visible { outline:2px solid white; outline-offset:2px; }
        button:disabled { opacity:.55; cursor:default; }
        svg { width:17px; height:17px; }
        p { margin:0; color:#ffcbb9; }
      `;
      doc.head.append(style);
      setPanel(child);
    } catch {
      active.current?.close();
      if (usePip) usePopup(true);
      setError(
        usePip
          ? "Floating window unavailable. Try again to open a popup."
          : "Allow popups to open recorder controls.",
      );
    } finally {
      setOpening(false);
    }
  }

  return (
    <>
      <Icon
        label={panel ? "Close floating controls" : "Float controls"}
        disabled={opening || stopped}
        onClick={open}
      >
        <PictureInPicture2 />
      </Icon>

      {error && <small role="status">{error}</small>}
      {panel &&
        !panel.closed &&
        createPortal(
          <main aria-label="Recorder controls">
            <header>
              <strong>
                {stopped ? "Saving" : paused ? "Paused" : "Recording"}
              </strong>
              <time>{fmt(time)}</time>
              <Icon label="Close controls" onClick={() => panel.close()}>
                <X />
              </Icon>
            </header>
            <section>
              {mic && (
                <Icon
                  label={
                    mic.track.enabled ? "Mute microphone" : "Unmute microphone"
                  }
                  disabled={stopped}
                  onClick={() => mute(mic)}
                >
                  {mic.track.enabled ? <Mic /> : <MicOff />}
                </Icon>
              )}
              <Icon
                label="Mark chapter"
                disabled={paused || stopped || marks >= 80}
                onClick={mark}
              >
                <BookmarkPlus /> {marks || ""}
              </Icon>
              <button disabled={stopped} onClick={toggle}>
                {paused ? <Play /> : <Pause />}
                {paused ? "Resume" : "Pause"}
              </button>
              <button disabled={stopped} onClick={finish}>
                <Square fill="currentColor" /> Stop
              </button>
            </section>
            {warning && <p role="status">{warning}</p>}
          </main>,
          panel.document.body,
        )}
    </>
  );
}
