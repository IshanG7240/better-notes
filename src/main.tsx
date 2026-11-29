import { createRoot } from "react-dom/client";
import "@xyflow/react/dist/style.css";
import "./styles.css";
import { ensureApi } from "./webapi";

const root = document.getElementById("root")!;
// The app (and its store, which reads preferences as it loads) is only imported once its bridge (src/api.ts) is ready:
// in a browser that can mean signing in first.
ensureApi(root)
  .then(async () => {
    const [{ default: App }, { useStore }] = await Promise.all([import("./App"), import("./store")]);
    (window as unknown as { __bn: typeof useStore }).__bn = useStore; // handy for dev/testing
    createRoot(root).render(<App />);
  })
  .catch((err) => {
    console.error(err);
    const box = document.createElement("div");
    box.className = "boot-error";
    box.innerHTML = `<p>Couldn't start Better Notes.</p><p class="boot-msg"></p><button>Try again</button>`;
    box.querySelector(".boot-msg")!.textContent = String(err?.message || err);
    box.querySelector("button")!.onclick = () => location.reload();
    root.replaceChildren(box);
  });
