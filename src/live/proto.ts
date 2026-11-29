/** The messages between the app and the sync server (sync/): one byte of kind, then the payload. */
export const M = {
  /** both ways: "this is what I have" (a Yjs state vector) */
  HAVE: 0,
  /** both ways: a Yjs update */
  UPDATE: 1,
  /** up: JSON, shown to the others as it is; down: u32 connection number, then that JSON */
  PRESENCE: 2,
  /** up: a fresh access token (the old one is about to end) */
  AUTH: 3,
  /** down, JSON: who you are here { conn, role, epoch, v } */
  WELCOME: 10,
  /** down, JSON: everyone connected */
  ROSTER: 11,
  /** down, JSON: your role changed { role } */
  ROLE: 12,
  /** down: you have everything I had when you asked */
  SYNCED: 13,
  /** down: u32, how many more of your updates are now stored for good */
  ACK: 14,
} as const;

/** Why the server hung up. */
export const CLOSE = { auth: 4401, denied: 4403, gone: 4404, tooBig: 4413, tooFast: 4429, outdated: 4426 } as const;
/** first WebSocket subprotocol; the second is the access token (never in the address, which ends up in logs) */
export const PROTOCOL = "bn1";

export interface Person { conn: number; uid: string; username: string; name: string; color: number; role: string }
export interface Welcome { conn: number; role: "owner" | "editor" | "viewer"; epoch: string; v: number }

const enc = new TextEncoder(), dec = new TextDecoder();
export function pack(kind: number, body?: Uint8Array | string): Uint8Array {
  const b = typeof body === "string" ? enc.encode(body) : (body ?? new Uint8Array());
  const out = new Uint8Array(b.length + 1);
  out[0] = kind;
  out.set(b, 1);
  return out;
}
export const packJson = (kind: number, v: unknown) => pack(kind, JSON.stringify(v));
export const readJson = <T>(m: Uint8Array): T => JSON.parse(dec.decode(m.subarray(1))) as T;
export const readText = (m: Uint8Array) => dec.decode(m.subarray(1));
export function packU32(kind: number, n: number, rest?: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + (rest?.length ?? 0));
  out[0] = kind;
  new DataView(out.buffer).setUint32(1, n);
  if (rest) out.set(rest, 5);
  return out;
}
export const readU32 = (m: Uint8Array) => new DataView(m.buffer, m.byteOffset).getUint32(1);
