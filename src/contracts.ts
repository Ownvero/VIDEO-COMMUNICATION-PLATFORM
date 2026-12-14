// Times use seconds except explicit millisecond adjustments. A clip is a half-open interval of a source.
export type Cue = { start: number; end: number; text: string };
export type Focus = { at: number; scale: number; x: number; y: number };
export type Clip = {
  focus?: Focus[];
  id: string;
  source: string;
  start: number;
  end: number;
};
export type Box = { x: number; y: number; w: number; h: number }; // normalized to source
export type Tracks = { camera?: string; mic?: string; system?: string };
export type Mix = {
  sourceOffsets?: Record<string, number>; // linked source ID to signed milliseconds
  offsets?: Partial<Record<keyof Tracks, number>>; // signed milliseconds
  mic: number;
  system: number;
  x: number;
  y: number;
  size: number;
  square: boolean;
};
export type Layout = {
  effects?: import("./audio.ts").Effects;
  mix?: Mix;
  background: string;
  gradient?: string;
  border?: boolean;
  captionStyle?: "Classic" | "Paper" | "Highlight";
  padding: number;
  radius: number;
  ratio: number;
  gain: number;
  fade?: number;
  title: string;
  masks: Box[];
  captions: boolean;
};
export type Chapter = {
  time: number;
  title: string;
  detail?: string;
  still?: number;
  omitImage?: boolean;
  pin?: { x: number; y: number };
};
export type Edit = {
  trackOverrides?: { from: string; to: string }[];
  clips: Clip[];
  layout: Layout;
  cues: Cue[];
  chapters?: Chapter[];
};
export type Source = {
  tracks?: Tracks;
  id: string;
  name: string;
  mime: string;
  width: number;
  height: number;
  duration: number;
  chunks: number;
  storedBytes?: number; // preserved raw size when recovery excluded a partial trailing block
  bytes: number;
};
export type Version = { name: string; created: number; edit: Edit };
export type Project = {
  revision?: string; // local concurrency token, reset when importing a copy
  versions?: Version[];
  folder?: string;
  archived?: boolean;
  lesson?: number;
  version: 1;
  id: string;
  title: string;
  created: number;
  updated: number;
  sources: Source[];
  edit: Edit;
  tags: string[];
  favorite: boolean;
  trashed: boolean;
  notes: string;
};
export type Publication = {
  audience?: "unlisted" | "team" | "public";
  title: string;
  mime: string;
  size: number;
  duration: number;
  password?: string;
  expiresIn?: number;
  download: boolean;
  cues: Cue[];
};
export type Share = {
  token: string;
  title: string;
  duration: number;
  download: boolean;
  cues: Cue[];
  expiresAt: number | null;
  views: number;
};
export type Discussion = {
  id: string;
  author: string;
  body: string;
  time: number;
  parent?: string | null;
  created: number;
  resolved: boolean;
};
