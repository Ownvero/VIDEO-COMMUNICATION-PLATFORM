// All times use seconds. A clip is a half-open interval of a source.
export type Cue = { start: number; end: number; text: string };
// Local speech output under review. Confidence is a mean decoder probability
// in 0..1, not calibrated accuracy. Applied captions keep only Cue fields.
export type RecognisedWord = {
  start: number;
  end: number;
  text: string;
  confidence: number;
};
export type RecognisedCue = Cue & {
  confidence?: number;
  words?: RecognisedWord[];
};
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
  mic: number;
  system: number;
  x: number;
  y: number;
  size: number;
  square: boolean;
};
export type Layout = {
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
  clips: Clip[];
  layout: Layout;
  cues: Cue[];
  chapters?: Chapter[];
  // Seconds a linked camera, microphone or shared-audio track is delayed
  // against its main recording, keyed by the track's source id. Positive
  // values play the track later. Media files are never changed.
  offsets?: Record<string, number>;
};
// A named snapshot of the edit. Snapshots reference the project's sources
// and never copy media.
export type Version = { id: string; name: string; created: number; edit: Edit };
export type Source = {
  tracks?: Tracks;
  id: string;
  name: string;
  mime: string;
  width: number;
  height: number;
  duration: number;
  chunks: number;
  bytes: number;
};
export type Project = {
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
  versions?: Version[];
};
export type Publication = {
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
