// Read-only sharing in People: the header's "Share view" popover and "Sharing … · Stop" pills,
// the system card + live viewer for a share a contact gives me, and the profile section.
// Text from a contact is untrusted: textContent only, cleanText'd and capped to its tail.
import type { Contact } from "@jarvis/core";
import type { WorkShare, WorkViewing } from "../src/core/collab-work.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { REASONS, cleanText } from "./collab-text.js";
import { type Ctx, T, at, btn, el, isolate, lc } from "./people-shared.js";

const MAX_VIEW_CHARS = 40_000;
const MAX_TITLE = 80;
const NEAR_BOTTOM_PX = 24;
const TS = () => MESSAGES.peopleShareUi(PRIMARY_LANGUAGE);

/** A role of any kind lets the daemon accept a share; it still checks on its side. */
export const canShare = (c: Contact): boolean =>
  c.state === "active" && Object.keys(c.roles).length > 0;

const reasonText = (reason: string): string =>
  T().reasons[reason] ?? (PRIMARY_LANGUAGE === "en" ? REASONS[reason] : undefined) ?? TS().failed;

type Target = { value: string; label: string; req: { sessionId: string } | { terminalId: string } };

export type PeopleShares = {
  /** Header: the Share view button and one pill per share I give this contact. */
  headerControls(c: Contact, onShare: () => void): HTMLElement[];
  /** The popover body for choosing what to share. */
  sharePop(c: Contact, close: () => void): HTMLElement;
  /** Thread: one system card per share this contact gives me. */
  cards(login: string): HTMLElement[];
  /** Profile section (shares both ways for this contact). */
  section(c: Contact): HTMLElement;
  /** Re-reads the text of open viewers; called on a push. */
  refresh(): Promise<void>;
  /** Replaces the lists from a work snapshot or a viewing push. */
  set(next: { shares?: WorkShare[]; viewing?: WorkViewing[] }): void;
};

export function createShares(ctx: Ctx): PeopleShares {
  const { s } = ctx;
  // One persistent <pre> per viewer, so a re-render keeps its scroll position.
  const pres = new Map<string, HTMLPreElement>();

  const stop = (id: string): void => {
    ctx.api.workShareStop({ id }).then(
      (r) => {
        if (!r.ok) ctx.fail(reasonText(r.reason), "main");
      },
      () => ctx.fail(TS().failed, "main"),
    );
  };

  const paint = (id: string): void => {
    const v = s.viewText.get(id);
    let pre = pres.get(id);
    if (pre === undefined) {
      pre = el("pre", "people-share-text");
      pre.dir = "auto";
      pres.set(id, pre);
    }
    const text = cleanText(v?.text ?? "");
    const tail = text.length > MAX_VIEW_CHARS ? text.slice(-MAX_VIEW_CHARS) : text;
    if (pre.textContent === tail) return;
    const atBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight <= NEAR_BOTTOM_PX;
    pre.textContent = tail;
    if (atBottom) pre.scrollTop = pre.scrollHeight;
  };

  const titleOf = (t: string): string => cleanText(t, MAX_TITLE);

  const viewer = (v: WorkViewing): HTMLElement => {
    const box = el("div", "people-share-viewer");
    paint(v.id);
    const pre = pres.get(v.id) as HTMLPreElement;
    if (!s.viewText.has(v.id)) pre.textContent = TS().loading;
    const foot = el("div", "people-share-foot");
    if (v.state === "live") foot.append(btn(TS().stopViewing, () => stop(v.id)));
    else foot.append(el("span", "people-muted", TS().stopped));
    box.append(pre, foot);
    return box;
  };

  const toggleOpen = (id: string): void => {
    if (s.viewerOpen.has(id)) {
      s.viewerOpen.delete(id);
      pres.delete(id);
    } else s.viewerOpen.add(id);
    ctx.render();
    void refresh();
  };

  // Reads are serialised: a push during a read queues one more pass instead of racing it.
  let reading = false;
  let again = false;
  async function refresh(): Promise<void> {
    for (const id of [...pres.keys()]) if (!s.viewing.some((v) => v.id === id)) pres.delete(id);
    for (const id of [...s.viewerOpen])
      if (!s.viewing.some((v) => v.id === id)) s.viewerOpen.delete(id);
    // Nothing open to read: the caller has rendered (or renders) already; once per push.
    if (s.viewerOpen.size === 0 && s.viewText.size === 0) return;
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      do {
        again = false;
        for (const id of [...s.viewerOpen]) {
          try {
            const [one] = await ctx.api.workViewing({ id });
            if (one !== undefined) s.viewText.set(id, one);
          } catch {
            // Keep what is shown.
          }
        }
        for (const id of [...s.viewText.keys()]) if (!s.viewerOpen.has(id)) s.viewText.delete(id);
      } while (again);
    } finally {
      reading = false;
    }
    ctx.render();
  }

  return {
    headerControls(c, onShare) {
      const out: HTMLElement[] = [];
      if (canShare(c)) out.push(btn(TS().shareView, onShare, "people-btn"));
      for (const sh of s.shares.filter((x) => lc(x.login) === lc(c.login))) {
        const pill = el("span", "people-share-pill");
        const text = el(
          "span",
          "people-ellipsis",
          TS().sharing(titleOf(sh.title), isolate(at(c.displayLogin))),
        );
        pill.append(
          el("span", "people-system-dot"),
          text,
          btn(TS().stop, () => stop(sh.id), "people-link"),
        );
        out.push(pill);
      }
      return out;
    },

    sharePop(c, close) {
      const box = el("div", "people-pop");
      box.append(el("div", "people-lbl", TS().shareTitle));
      const err = el("div", "people-error");
      err.hidden = true;
      const list = el("div", "people-share-targets");
      list.append(el("div", "people-muted", TS().loading));
      box.append(list, err);
      const start = (t: Target): void => {
        err.hidden = true;
        ctx.api.workShareStart({ login: c.login, ...t.req }).then(
          (r) => {
            if (r.ok) close();
            else {
              err.textContent = reasonText(r.reason);
              err.hidden = false;
            }
          },
          () => {
            err.textContent = TS().failed;
            err.hidden = false;
          },
        );
      };
      void (async () => {
        const targets: Target[] = [];
        try {
          for (const x of await ctx.api.listSessions()) {
            if (x.project === null || x.state === "done" || x.state === "dead") continue;
            targets.push({
              value: `session\n${x.id}`,
              label: `${TS().agentSession} · ${cleanText(x.project, 60)}`,
              req: { sessionId: x.id },
            });
          }
          const ws = await ctx.api.workspaceSnapshot();
          for (const t of ws.tabs) {
            if (t.kind !== "terminal") continue;
            const name = t.customTitle ?? (t.title !== "" ? t.title : TS().terminal);
            targets.push({
              value: `terminal\n${t.id}`,
              label: `${cleanText(name, 60)} · ${cleanText(t.project, 60)}`,
              req: { terminalId: t.id },
            });
          }
        } catch {
          // Show what we have.
        }
        if (targets.length === 0) {
          list.replaceChildren(el("div", "people-muted", TS().shareEmpty));
          return;
        }
        list.replaceChildren(
          ...targets.map((t) => {
            const b = btn("", () => start(t), "people-card");
            b.append(el("span", "people-ellipsis", t.label));
            return b;
          }),
        );
      })();
      box.append(btn(T().cancel, close, "people-link"));
      return box;
    },

    cards(login) {
      return s.viewing
        .filter((v) => lc(v.login) === lc(login))
        .map((v) => {
          const wrap = el("div", "people-share-card");
          const line = el("div", "people-system");
          const text = el(
            "span",
            "people-ellipsis",
            TS().isSharing(isolate(at(v.login)), titleOf(v.title)),
          );
          line.append(el("span", "people-system-dot"), text);
          line.append(
            btn(
              s.viewerOpen.has(v.id) ? TS().close : TS().open,
              () => toggleOpen(v.id),
              "people-link",
            ),
          );
          wrap.append(line);
          if (s.viewerOpen.has(v.id)) wrap.append(viewer(v));
          return wrap;
        });
    },

    section(c) {
      const box = el("div", "people-together");
      const h = el("div", "people-lbl", TS().sectionTitle);
      box.append(h);
      let any = false;
      for (const sh of s.shares.filter((x) => lc(x.login) === lc(c.login))) {
        any = true;
        const row = el("div", "people-card");
        row.append(
          el(
            "span",
            "people-ellipsis",
            TS().sharing(titleOf(sh.title), isolate(at(c.displayLogin))),
          ),
        );
        row.append(btn(TS().stop, () => stop(sh.id), "people-link"));
        box.append(row);
      }
      for (const v of s.viewing.filter((x) => lc(x.login) === lc(c.login))) {
        any = true;
        const row = el("div", "people-card");
        row.append(el("span", "people-ellipsis", titleOf(v.title)));
        row.append(
          btn(
            s.viewerOpen.has(v.id) ? TS().close : TS().open,
            () => toggleOpen(v.id),
            "people-link",
          ),
        );
        box.append(row);
      }
      if (!any) box.append(el("div", "people-muted", TS().none));
      return box;
    },

    refresh,

    set(next) {
      if (next.shares !== undefined) s.shares = next.shares;
      if (next.viewing !== undefined) s.viewing = next.viewing;
    },
  };
}
