import type { Node, Edge } from "@xyflow/react";

export type Kind = "idea" | "question" | "risk" | "task" | "note";
export const KINDS: Kind[] = ["idea", "question", "risk", "task", "note"];

export type CardData = {
  title: string;
  /** one bullet per line; leading double-spaces indent */
  bullets: string;
  kind: Kind;
  ghost?: boolean;
  focus?: boolean;
  /** AI rewrite suggestion awaiting accept/reject */
  proposal?: { title: string; bullets: string };
  /** AI suggests removing this card (value = reason); awaiting accept/reject */
  del?: string;
  /** per-card text size multiplier (default 1) */
  fs?: number;
  /** pinned cards keep their place when you use a layout tool */
  pinned?: boolean;
  /** notes hidden: the card shows its title only */
  folded?: boolean;
};
export type CardNodeT = Node<CardData, "card">;

export type FrameData = {
  title: string;
  color: number;
  focus?: boolean;
  fs?: number;
  /** collapsed into a single block; `members` are the (hidden) nodes inside, `box` what to restore */
  collapsed?: boolean;
  /** made by the assistant in Suggest mode, awaiting accept/reject */
  ghost?: boolean;
  members?: string[];
  /** `at`: where each member was, from the frame's corner (inside `box`, which older versions replace as a whole) */
  box?: { w: number; h: number; at?: Record<string, [number, number]> };
  /** resized by hand: fitting only grows it (never shrinks it below the size you gave it) */
  sized?: boolean;
};
export type FrameNodeT = Node<FrameData, "frame">;
export type AppNode = CardNodeT | FrameNodeT;
export const isCard = (n: AppNode): n is CardNodeT => n.type === "card";
export const isFrame = (n: AppNode): n is FrameNodeT => n.type === "frame";

export type NoteEdge = Edge;
export type Theme = "dark" | "light" | "paper" | "dusk" | "glass";
export const THEMES: Theme[] = ["dark", "light", "paper", "dusk", "glass"];
export type View = "canvas" | "outline";
export type LineMode = "all" | "focus" | "selected" | "off";
export type EdgeStyle = "curve" | "step" | "line";

/** what decides card sizes. On a shared board it belongs to the board, so cards are the same size for everyone */
export interface Look { cardW: number; fs: number; font: "sans" | "serif" | "mono" }
export interface Board {
  id: string;
  name: string;
  nodes: AppNode[];
  edges: NoteEdge[];
  updatedAt: number;
  look?: Look;
}
export type Role = "owner" | "editor" | "viewer";
export interface BoardMeta {
  id: string;
  name: string;
  updatedAt: number;
  group?: string;
  /** set for online boards only: what you may do with it, and where it lives */
  cloud?: { role: Role; groupId?: string; mine: boolean; owner?: string; shared: boolean };
}

export interface AgentResult {
  answer: string;
  trace?: string[];
  ops: GraphOps;
  edits: { id: string; title: string; bullets: string[] }[];
  deletes: { id: string; reason: string }[];
  unlinks: { from: string; to: string }[];
  groups?: { title: string; members: string[] }[];
  structure?: StructureResult;
  steps: number;
}
export type ImportCard = { title: string; bullets: string[]; kind: Kind };
export type StructureResult =
  | { kind: "import"; title: string; summary: string; sections: { title: string; cards: ImportCard[] }[]; links: { from: string; to: string; label: string; type?: string }[] }
  | { kind: "arrange"; sections: { title: string; ids: string[] }[]; loose: string[]; renames: { id: string; title: string }[] }
  | { kind: "condense"; merges: { from: string[]; title: string; bullets: string[]; kind: Kind }[] };
export type ImportDetail = "compact" | "normal" | "detailed";
export interface AskEntry { id: string; q: string; a: string; t: number; added: number; edited: number; links: number; removed?: number; unlinked?: number; grouped?: number; changes?: string; steps: number; error?: boolean; /** the full request as sent (q is the short label shown) */ full?: string; /** tool calls of the turn, with errors */ trace?: string[] }
export interface GraphOps {
  summary: string;
  nodes: { id: string; title: string; bullets: string[]; kind: Kind }[];
  edges: { from: string; to: string; label: string; type?: string }[];
}

export interface RewriteOps {
  summary: string;
  cards: { id: string; title: string; bullets: string[] }[];
}

export type AskAction = "ask" | "group" | "split" | "expand" | "rewrite" | "risks" | "gaps" | "connect" | "dump" | "arrange" | "condense" | "doc";

export interface Settings {
  hasKey: boolean;
  model: string;
  effort: string;
  budget: number;
}

export interface Bucket {
  input: number;
  output: number;
  cost: number;
  calls: number;
}
export interface UsageSummary {
  last: { input: number; output: number; cost: number; model: string } | null;
  session: Bucket;
  today: Bucket;
  total: Bucket;
  budget: number;
}

type Res<T> = { ok: true; data: T; usage: UsageSummary } | { ok: false; error: string };
/** a board or a group: what people are invited to */
export type Target = { board: string } | { group: string };
export interface GroupMeta { id: string; name: string; role: Role; people: number }
export interface PersonOn { userId: string; role: Role; via: string; username: string; name: string; color: number }
export interface Invite { id: string; kind: "board" | "group"; name: string; role: Role; from: string; fromName: string; boards: number }
export interface WaitingInvite { id: string; role: Role; username: string; name: string }
/** an invite link: anyone signed in who has it can join */
export interface JoinLink { url: string; role: "editor" | "viewer" }
export interface LinkInfo { kind: "board" | "group"; id: string; name: string; role: Role; from: string; fromName: string; boards: number; mine: Role | null }
export interface Me { uid: string; email: string; username: string; name: string; color: number }
/** an earlier version of a synced board: `key` names it, `at` is when the board looked like that */
export interface BoardVersion { key: number; at: number }
/** a newer release of the desktop app; `ready`: downloaded, a restart installs it */
export interface AppUpdate { version: string; ready: boolean }
export interface Cloud {
  /** null: not signed in (desktop only; the web version always is) */
  me(): Me | null;
  signIn(): void;
  signOut(): Promise<void>;
  has(id: string): boolean;
  meta(id: string): BoardMeta | undefined;
  groups(): GroupMeta[];
  /** the last try to reach the account failed: lists are from memory */
  offline(): boolean;
  /** read lists again (throws never; see offline) */
  refresh(): Promise<void>;
  create(b: Board, groupId?: string): Promise<void>;
  remove(id: string): Promise<void>;
  move(id: string, groupId: string | null): Promise<void>;
  newGroup(name: string): Promise<string>;
  renameGroup(id: string, name: string): Promise<void>;
  deleteGroup(id: string): Promise<void>;
  people(t: Target): Promise<PersonOn[]>;
  waiting(t: Target): Promise<WaitingInvite[]>;
  /** null, or why not */
  invite(username: string, role: Role, t: Target): Promise<string | null>;
  invites(): Promise<Invite[]>;
  /** the board to open afterwards, if it was one */
  answer(id: string, accept: boolean): Promise<string | null>;
  cancelInvite(id: string): Promise<void>;
  /** the invite link of something one owns; null: there is none. Undefined: this app can't make links */
  link(t: Target): Promise<JoinLink | null | undefined>;
  /** make it, change what it gives, or (null) turn it off */
  setLink(t: Target, role: "editor" | "viewer" | null): Promise<JoinLink | null>;
  /** what a link leads to; null: it doesn't work any more */
  peekLink(token: string): Promise<LinkInfo | null>;
  /** the id of the board or group */
  joinLink(token: string): Promise<string | null>;
  setRole(userId: string, role: Role, t: Target): Promise<void>;
  removePerson(userId: string, t: Target): Promise<void>;
  handOver(userId: string, t: Target): Promise<void>;
  usernameFree(name: string): Promise<boolean>;
  /** null, or why not */
  setUsername(name: string, display: string): Promise<string | null>;
  /** boards others would lose if this account were deleted */
  sharedBoards(): Promise<{ id: string; name: string }[]>;
  /** the account's settings (never the API key); save changes only what it is given */
  settings: { load(): Promise<{ prefs: Record<string, unknown>; settings: Record<string, unknown> }>; save(prefs: Record<string, unknown>, settings: Record<string, unknown>): Promise<void> };
  live: { url: string; token(fresh?: boolean): Promise<string | null> };
  /** earlier versions (owners and editors) */
  history: {
    list(board: string): Promise<BoardVersion[]>;
    get(board: string, key: number): Promise<Board | null>;
    /** keep the board as it is now, as one more version */
    keep(b: Board): Promise<void>;
  };
}

declare global {
  interface Window {
    api: {
      /** true when running as a plain web page (src/webapi.ts), absent in the desktop app */
      web?: boolean;
      /** online boards, accounts and the people on them (only when the app was built with a cloud; see src/web/cloud.ts) */
      cloud?: Cloud;
      /** the desktop app's sign-in helpers: the session kept in the OS keychain, and the system browser */
      auth?: {
        get(k: string): Promise<string | null>;
        set(k: string, v: string): Promise<void>;
        remove(k: string): Promise<void>;
        /** start waiting for the browser to come back; gives the address it should come back to */
        listen(): Promise<string>;
        open(url: string): Promise<void>;
        onCode(cb: (r: { code?: string; error?: string }) => void): () => void;
      };
      /** the signed-in account (web version with a cloud backend only) */
      account?: {
        email: string;
        signOut(): Promise<void>;
        deleteAccount(): Promise<void>;
        shares(): Promise<{ boardId: string; url: string }[]>;
        unshare(boardId: string): Promise<void>;
      };
      share: { save(name: string, html: string, boardId?: string): Promise<{ ok: boolean; canceled?: boolean; path?: string; url?: string; error?: string }> };
      prefs: { all(): Record<string, unknown>; set(k: string, v: unknown): void };
      chats: { load(id: string): { ask?: AskEntry[]; claude?: unknown } | null; save(id: string, part: "ask" | "claude", v: unknown): void };
      lifecycle: { onFlush(cb: () => void): void; flushed(): void };
      /** desktop app only: newer releases */
      update?: { get(): Promise<AppUpdate | null>; install(): Promise<void>; onFound(cb: (u: AppUpdate) => void): () => void };
      boards: {
        list(): Promise<BoardMeta[]>;
        load(id: string): Promise<Board | null>;
        save(b: Board): Promise<boolean>;
        remove(id: string): Promise<boolean>;
        setGroup(id: string, name: string): Promise<boolean>;
      };
      settings: {
        get(): Promise<Settings>;
        set(p: { apiKey?: string; model?: string; effort?: string; budget?: number }): Promise<boolean>;
      };
      usage: { get(): Promise<UsageSummary> };
      chatcli: {
        send(a: { boardId: string; boardName: string; text: string; sessionId: string; resume: boolean; selection: string[] }): Promise<boolean>;
        stop(): Promise<boolean>;
        onEvent(cb: (e: { kind: "delta" | "tool" | "done" | "error"; text: string }) => void): () => void;
      };
      chat: {
        open(a: { boardId: string; cols: number; rows: number; dir?: string }): Promise<boolean>;
        pickDir(start?: string): Promise<string | null>;
        write(d: string): void;
        resize(cols: number, rows: number): void;
        close(): Promise<boolean>;
        kill(boardId: string): Promise<boolean>;
        onData(cb: (d: string) => void): () => void;
        onExit(cb: () => void): () => void;
      };
      workspace: { sync(boardId: string, md: string, json: string): Promise<boolean> };
      ai: {
        agent(req: unknown): Promise<Res<AgentResult>>;
        cancel(): Promise<boolean>;
        onProgress(cb: (p: { text?: string; stream?: string; live?: boolean; apply?: Partial<AgentResult> & { nodes?: GraphOps["nodes"]; edges?: GraphOps["edges"] } }) => void): void;
      };
    };
  }
}
