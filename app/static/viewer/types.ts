// Shapes of the JSON the server sends and stores. See exporter.py and edits.py.
import type { PaperSetting } from '../bridge.js';

// An affine transform [a, b, c, d, e, f], or a bare [x, y] move when stored.
export type Matrix = number[];
export type Box = [number, number, number, number];

export interface LayerInfo {
  id: string;
  name: string;
  visible?: boolean;
  locked?: boolean;
  opacity?: number;
  start?: number;
  count?: number;
}

export interface ManifestImage {
  layer?: string;
  src: string;
  quad: number[][];
  uv: number[];
  t: number;
  // The PDF page, counted from 0, of a page placed in the viewer.
  page?: number;
}

export interface Manifest {
  id: string;
  title: string;
  bg: string;
  bounds: Box;
  images: ManifestImage[];
  layers?: LayerInfo[];
  t0: number;
  fingerprint: string;
  generation?: string;
  // A drawing started in the viewer, with no uploaded file. Only these take PDF pages.
  blank?: boolean;
  stats: { skipped: number; pdfMissing?: number; hiddenLayers?: number };
}

// One stroke drawn in the viewer. Other viewers may add fields, which are kept.
export interface InkRecord {
  id: string;
  p: number[];
  q?: number[];
  w: number;
  c: number;
  t: number;
  s?: boolean;
  h?: boolean;
  layer?: string;
  replayOrder?: number;
  replaySource?: string;
  [extra: string]: unknown;
}

// The background pattern, saved with the edits. The React UI sets it, so the type lives in bridge.ts.
export type { PaperSetting as Paper } from '../bridge.js';

// Fields are missing from a note nobody has edited yet.
export interface Edits {
  rev?: number;
  strokes?: Record<string, Matrix>;
  images?: Record<string, Matrix>;
  hidden?: number[];
  hiddenImages?: number[];
  colors?: Record<string, number>;
  ink?: InkRecord[];
  layers?: Record<string, string>;
  assignments?: Record<string, string>;
  widths?: Record<string, number>;
  paper?: PaperSetting;
}

export interface Profile {
  headingColors?: string[];
  // add takes a bare box or a box with a heading level.
  sections?: { hide?: Box[]; add?: (Box | { box: Box; level?: number })[] };
}

// What another viewer sends through the live socket: ink being drawn, its view, or that it left.
export interface PeerMessage {
  peer: string;
  key?: string;
  layer?: string;
  p?: number[];
  w?: number;
  c?: number;
  cancel?: boolean;
  left?: boolean;
  view?: Box;
  viewer?: string;
  name?: string;
  follow?: string | null;
}
export interface PeerView extends PeerMessage {
  view: Box;
  viewer: string;
  name: string;
  follow: string | null;
}
