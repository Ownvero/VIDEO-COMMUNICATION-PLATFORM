import { useEffect, useRef, useState } from "react";
import type { ReactNode, ButtonHTMLAttributes } from "react";
import { Moon, Sun, X, Check, Copy } from "lucide-react";
export const extension = location.protocol === "chrome-extension:";
export function Logo() {
  return (
    <div className="brand">
      <img width="30" height="30" src="/icon.svg" alt="" />
      Ownvero
    </div>
  );
}
export function Icon({
  label,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...props}
      className={"icon " + (props.className ?? "")}
    >
      {children}
    </button>
  );
}
export function Theme() {
  const [dark, set] = useState(
    document.documentElement.dataset.theme === "dark",
  );
  return (
    <Icon
      label={dark ? "Light theme" : "Dark theme"}
      onClick={() => {
        document.documentElement.dataset.theme = dark ? "light" : "dark";
        localStorage.setItem("theme", document.documentElement.dataset.theme);
        set(!dark);
      }}
    >
      {dark ? <Sun /> : <Moon />}
    </Icon>
  );
}
export function Modal({
  title,
  children,
  close,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={wide ? "wide" : ""}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="between">
        <h2>{title}</h2>
        <Icon label="Close" onClick={close}>
          <X />
        </Icon>
      </div>
      {children}
    </dialog>
  );
}
export function CopyText({
  value,
  title = "Copy link",
}: {
  value: string;
  title?: string;
}) {
  const [copied, set] = useState(false);
  return (
    <button
      onClick={() =>
        navigator.clipboard.writeText(value).then(
          () => {
            set(true);
            setTimeout(() => set(false), 1800);
          },
          () => prompt("Copy this text", value),
        )
      }
    >
      {copied ? <Check /> : <Copy />}
      {copied ? "Copied" : title}
    </button>
  );
}
export function errorText(e: unknown) {
  if (e instanceof DOMException && e.name === "NotAllowedError")
    return "Permission was declined or the picker was closed. Allow access when ready.";
  return e instanceof Error ? e.message : String(e);
}
export function Notice({ error }: { error: string }) {
  return error ? (
    <p role="alert" className="error">
      {error}
    </p>
  ) : null;
}
export function useEscapeError() {
  const [error, set] = useState("");
  const run = (action: () => Promise<unknown>) => {
    set("");
    void action().catch((e) => set(errorText(e)));
  };
  return { error, set, run };
}
export function Slider({
  name,
  value,
  min,
  max,
  step = 1,
  change,
  suffix = "",
}: {
  name: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  change: (n: number) => void;
  suffix?: string;
}) {
  return (
    <label className="slider">
      <span className="between">
        {name}
        <output>
          {+value.toFixed(2)}
          {suffix}
        </output>
      </span>
      <input
        type="range"
        aria-label={name}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => change(+e.target.value)}
      />
    </label>
  );
}
import { get } from "./store.ts";
import { AudioLines } from "lucide-react";
export function Poster({ source }: { source: string }) {
  const [url, set] = useState("");
  useEffect(() => {
    void get<string>("posters", source).then((v) => set(v || ""));
  }, [source]);
  return url ? <img src={url} alt="" /> : <AudioLines />;
}
