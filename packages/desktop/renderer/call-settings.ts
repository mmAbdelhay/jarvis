import type { CallStatus } from "../src/core/collab-calls.js";
import type { RendererApi } from "../src/ipc.js";

// B2: Settings → Calls. The Do-Not-Disturb toggle (no ring, callers hear
// "unavailable") and the recent calls, missed ones included. Logins come
// from the network: textContent only.

type Api = Pick<RendererApi, "callStatus" | "callSetDnd" | "onCall">;

type CallHistoryRow = CallStatus["history"][number];

const SHOWN = 20;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function describeCall(r: CallHistoryRow): string {
  const kind = r.kind === "video" ? "video call" : "voice call";
  const Kind = r.kind === "video" ? "Video call" : "Voice call";
  const who = `@${r.peer}`;
  switch (r.outcome) {
    case "missed":
      return r.direction === "in" ? `Missed ${kind} from ${who}` : `${Kind} to ${who} — missed`;
    case "no-answer":
      return `${Kind} to ${who} — no answer`;
    case "declined":
      return `${Kind} with ${who} — declined`;
    case "busy":
      return `${Kind} to ${who} — busy`;
    case "cancelled":
      return `${Kind} with ${who} — cancelled`;
    case "failed":
      return `${Kind} with ${who} — failed`;
    default:
      return `${Kind} with ${who}`;
  }
}

export function renderCallSettings(root: HTMLElement, api: Api): () => void {
  let disposed = false;
  let status: CallStatus | undefined;
  let error: string | undefined;

  const refresh = (): void => {
    api
      .callStatus()
      .then((s) => {
        status = s;
        error = undefined;
        render();
      })
      .catch(() => {
        error = "Couldn't read your calls.";
        render();
      });
  };

  function render(): void {
    if (disposed) return;
    const children: HTMLElement[] = [el("div", "lbl", "Calls")];
    const row = el("label", "settings-row");
    const dnd = el("input");
    dnd.type = "checkbox";
    dnd.checked = status?.dnd === true;
    dnd.disabled = status === undefined;
    dnd.addEventListener("change", () => {
      api
        .callSetDnd({ on: dnd.checked })
        .then((s) => {
          status = s;
          render();
        })
        .catch(() => {
          error = "Couldn't change Do Not Disturb.";
          render();
        });
    });
    row.append(dnd, el("span", undefined, "Do not disturb — calls don't ring"));
    children.push(row);
    const list = el("div", "settings-rows");
    const history = status?.history ?? [];
    if (status !== undefined && history.length === 0) {
      list.append(el("span", "settings-note", "No calls yet."));
    }
    for (const r of history.slice(0, SHOWN)) {
      const line = el("div", "settings-row");
      line.append(
        el("bdi", undefined, describeCall(r)),
        el("span", "settings-note", new Date(r.startedAt).toLocaleString()),
      );
      list.append(line);
    }
    children.push(list);
    if (error !== undefined)
      children.push(el("div", "settings-note settings-note--warning", error));
    root.replaceChildren(...children);
  }

  api.onCall((e) => {
    if (!disposed && (e.type === "history" || e.type === "ended")) refresh();
  });
  render();
  refresh();
  return () => {
    disposed = true;
  };
}
