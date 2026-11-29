import type { MatchResult, ScanPayload, TeamStatRow } from './types.js';

/**
 * Lossless wire format for GET /api/scan.
 *
 * Every row carries 20 metrics × 3 windows (lastN / season / previousSeason),
 * and each metric repeats the same per-match details in `history` — only `hit`
 * differs — while matchLog / h2hMatchLog repeat the same matches across teams.
 * That made the JSON response ~67 MB for ~4 MB of real content, which is slow to
 * build, download, parse, and too large for the Vercel CDN to cache.
 *
 * The encoder stores:
 *   - `objects`: each distinct small object once, packed as
 *     `[shapeIndex, ...values]` (key names live once in `shapes`).
 *     History entries are stored with `hit` blanked to null.
 *   - `sequences`: each distinct ordered list of history object indices once.
 *   - every stat `history` as `[sequenceIndex, hitCodes]` (one char per entry).
 *   - every `matchLog` / `h2hMatchLog` as an array of object indices.
 *
 * `decodeScanPayload` rebuilds exactly what `JSON.stringify(payload)` used to
 * send (same values and key order), so nothing downstream changes. Payloads
 * without `wireCodec` pass through `decodeScanPayload` unchanged.
 */
export const SCAN_WIRE_CODEC = 1;

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
/** `[index into shapes, ...values in that shape's key order]`. */
type PackedObject = [number, ...Json[]];
/** `[index into sequences, one hit code per entry]`. */
type EncodedHistory = [number, string];

export interface EncodedScanPayload extends Omit<ScanPayload, 'rows'> {
  wireCodec: typeof SCAN_WIRE_CODEC;
  shapes: string[][];
  objects: PackedObject[];
  sequences: number[][];
  rows: unknown[];
}

const STAT_WINDOWS = ['lastN', 'season', 'previousSeason'] as const;
const LOG_FIELDS = ['matchLog', 'h2hMatchLog'] as const;

// One character per history entry: hit true / false / null / key absent.
const HIT_TRUE = '1';
const HIT_FALSE = '0';
const HIT_NULL = 'n';
const HIT_ABSENT = '-';

const hasOwn = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The object as JSON.stringify would emit it (undefined dropped, NaN → null,
 * Dates → strings, …). Fast path for flat objects of plain primitives.
 */
function toJsonPrimitives(obj: Record<string, unknown>): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const key of Object.keys(obj)) {
    const value = obj[key];
    if (value === undefined) continue;
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    ) {
      out[key] = value;
      continue;
    }
    return JSON.parse(JSON.stringify(obj)) as Record<string, Json>;
  }
  return out;
}

function hitCode(entry: MatchResult): string {
  // An undefined hit is dropped by JSON.stringify, same as an absent key.
  if (!hasOwn(entry, 'hit') || entry.hit === undefined) return HIT_ABSENT;
  if (entry.hit === true) return HIT_TRUE;
  if (entry.hit === false) return HIT_FALSE;
  if (entry.hit === null) return HIT_NULL;
  throw new Error(`unsupported hit value ${String(entry.hit)}`);
}

export function encodeScanPayload(payload: ScanPayload): ScanPayload | EncodedScanPayload {
  const shapes: string[][] = [];
  const shapeIndex = new Map<string, number>();
  const objects: PackedObject[] = [];
  const objectIndex = new Map<string, number>();
  const sequences: number[][] = [];
  const sequenceIndex = new Map<string, number>();

  /** Store a small object once; returns its index in `objects`. */
  const intern = (obj: Record<string, unknown>): number => {
    const json = toJsonPrimitives(obj);
    const keys = Object.keys(json);
    const shapeKey = keys.join('\u0000');
    let shape = shapeIndex.get(shapeKey);
    if (shape === undefined) {
      shape = shapes.length;
      shapes.push(keys);
      shapeIndex.set(shapeKey, shape);
    }
    const packed: PackedObject = [shape, ...keys.map((k) => json[k])];
    const objKey = JSON.stringify(packed);
    let index = objectIndex.get(objKey);
    if (index === undefined) {
      index = objects.length;
      objects.push(packed);
      objectIndex.set(objKey, index);
    }
    return index;
  };

  const encodeHistory = (history: MatchResult[]): EncodedHistory => {
    const indices: number[] = [];
    let hits = '';
    for (const entry of history) {
      if (!isPlainObject(entry)) throw new Error('history entry is not an object');
      const code = hitCode(entry);
      // Blank `hit` in place so decoding restores the original key order.
      indices.push(intern(code === HIT_ABSENT ? { ...entry } : { ...entry, hit: null }));
      hits += code;
    }
    const seqKey = indices.join(',');
    let seq = sequenceIndex.get(seqKey);
    if (seq === undefined) {
      seq = sequences.length;
      sequences.push(indices);
      sequenceIndex.set(seqKey, seq);
    }
    return [seq, hits];
  };

  const encodeStats = (stats: unknown) => {
    if (!isPlainObject(stats)) return stats;
    const out: Record<string, unknown> = {};
    for (const [metric, stat] of Object.entries(stats)) {
      if (stat === undefined) continue;
      if (!isPlainObject(stat) || !Array.isArray(stat.history)) {
        throw new Error(`unexpected stat shape for ${metric}`);
      }
      out[metric] = { ...stat, history: encodeHistory(stat.history as MatchResult[]) };
    }
    return out;
  };

  const encodeLog = (log: unknown) => {
    if (!Array.isArray(log)) throw new Error('match log is not an array');
    return log.map((match) => {
      if (!isPlainObject(match)) throw new Error('match log entry is not an object');
      return intern(match);
    });
  };

  try {
    const rows = payload.rows.map((row) => {
      const out: Record<string, unknown> = { ...row };
      for (const window of STAT_WINDOWS) {
        if (out[window] !== undefined) out[window] = encodeStats(out[window]);
      }
      for (const field of LOG_FIELDS) {
        if (out[field] !== undefined) out[field] = encodeLog(out[field]);
      }
      return out;
    });
    return { ...payload, rows, wireCodec: SCAN_WIRE_CODEC, shapes, objects, sequences };
  } catch (err) {
    // Unexpected shape: send the plain payload rather than risk losing data.
    console.warn('[payloadCodec] sending unencoded payload', err);
    return payload;
  }
}

function isEncoded(payload: unknown): payload is EncodedScanPayload {
  return isPlainObject(payload) && payload.wireCodec === SCAN_WIRE_CODEC;
}

export function decodeScanPayload(payload: ScanPayload | EncodedScanPayload): ScanPayload {
  if (!isEncoded(payload)) return payload as ScanPayload;
  const { wireCodec: _codec, shapes, objects, sequences, ...rest } = payload;

  // Always build a fresh object so no two rows share (and could mutate) one.
  const unpack = (index: number): Record<string, Json> => {
    const [shape, ...values] = objects[index];
    const keys = shapes[shape];
    const obj: Record<string, Json> = {};
    for (let i = 0; i < keys.length; i += 1) obj[keys[i]] = values[i];
    return obj;
  };

  const decodeHistory = ([seq, hits]: EncodedHistory) =>
    sequences[seq].map((objIdx, i) => {
      const entry = unpack(objIdx);
      const code = hits[i];
      if (code === HIT_TRUE) entry.hit = true;
      else if (code === HIT_FALSE) entry.hit = false;
      else if (code === HIT_NULL) entry.hit = null;
      return entry;
    });

  const decodeStats = (stats: unknown) => {
    if (!isPlainObject(stats)) return stats;
    const out: Record<string, unknown> = {};
    for (const [metric, stat] of Object.entries(stats)) {
      out[metric] = { ...(stat as object), history: decodeHistory((stat as { history: EncodedHistory }).history) };
    }
    return out;
  };

  const rows = rest.rows.map((row) => {
    const out: Record<string, unknown> = { ...(row as object) };
    for (const window of STAT_WINDOWS) {
      if (out[window] !== undefined) out[window] = decodeStats(out[window]);
    }
    for (const field of LOG_FIELDS) {
      if (out[field] !== undefined) out[field] = (out[field] as number[]).map(unpack);
    }
    return out as unknown as TeamStatRow;
  });
  return { ...rest, rows } as ScanPayload;
}
