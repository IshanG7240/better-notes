// The desktop app runs these in its main process (electron/main.mjs, "ai:agent"); the web version runs the very same
// code in the page, calling Anthropic straight from the browser with the user's own key.
import { runAgent } from "../../electron/agent.mjs";
import { runImport, runArrange, runCondense } from "../../electron/structure.mjs";
import { costOf } from "../../electron/pricing.mjs";
import type { Backend } from "./backend";

type Cfg = { apiKey: string; model: string; effort: string; budget: number; browser: true };
type Emit = (p: unknown) => void;
type Req = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- same loose shape the desktop IPC passes

export async function runAI(req: Req, cfg: Cfg, boards: Backend["boards"], emit: Emit, signal: AbortSignal) {
  if (!cfg.apiKey) throw new Error("No API key set. Open Settings and paste your Anthropic API key.");
  let r: { data: unknown; usage: unknown };
  if (req.mode === "dump") {
    r = await runImport({ text: req.text ?? "", detail: req.detail, boardTitles: (req.board?.nodes ?? []).map((n: { title: string }) => n.title) }, cfg, emit, signal);
  } else if (req.mode === "condense") {
    r = await runCondense(req.arrange, cfg, emit, signal);
  } else if (req.mode === "arrange") {
    r = await runArrange({ ...req.arrange, history: req.history ?? [] }, cfg, emit, signal);
  } else {
    // other boards in the same group (never all boards), slimmed down to cards + links
    const all = await boards.list();
    const gname = all.find((b) => b.id === req.boardId)?.group;
    if (gname) {
      const sibs = [];
      for (const m of all) {
        if (m.group !== gname || m.id === req.boardId) continue;
        const b = await boards.load(m.id);
        if (!b) continue;
        sibs.push({
          id: m.id, name: b.name || "Untitled",
          nodes: (b.nodes ?? []).filter((x) => x.type === "card" && !x.data?.ghost).map((x) => ({ id: x.id, title: x.data?.title ?? "", bullets: (x.data as { bullets?: string }).bullets ?? "", kind: (x.data as { kind?: string }).kind ?? "idea" })),
          edges: (b.edges ?? []).filter((x) => !(x.data as { ghost?: boolean } | undefined)?.ghost).map((x) => ({ from: x.source, to: x.target, label: typeof x.label === "string" ? x.label : "" })),
        });
      }
      req.siblings = sibs;
      req.groupName = gname;
    }
    r = await runAgent(req, cfg, emit as () => void, signal); // (its JS default parameter makes TS think it takes no arguments)
  }
  return { data: r.data, last: costOf(cfg.model, r.usage) as { input: number; output: number; cost: number; model: string } };
}
