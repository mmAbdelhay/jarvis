// Add person → From GitHub (design/collab/beta2/github-friends.html): the owner's GitHub
// followers and the people they follow, split into "On Jarvis" (a verified discovery card) and
// "Not on Jarvis yet". Connect sends a request without an invite; the rest get an invite link.
//
// Logins come from GitHub and from other people: textContent only, after cleanText, in <bdi>.
// The panel is built once; the search field is never rebuilt, so typing keeps focus.
import type { ContactState } from "@jarvis/core";
import type { GithubPeople, GithubPersonRow } from "../src/core/collab-discovery.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { icon } from "./collab-icons.js";
import { rebuildKeepFocus } from "./collab-modal.js";
import { cleanText } from "./collab-text.js";
import { avatar, bdi } from "./collab-ui.js";
import { btn, el } from "./people-shared.js";

export type GithubFriendsApi = Pick<
  RendererApi,
  "collabGithubPeople" | "collabGithubConnect" | "onCollabGithub" | "collabCreateInvite"
>;

export type GithubFriends = {
  element: HTMLElement;
  /** The tab became visible: load (or refresh from cache). */
  show(): void;
  /** The dialog closed: late answers are dropped and transient row states cleared. */
  reset(): void;
  /** The search field, to focus when the tab opens. */
  focusTarget(): HTMLElement;
};

const T = () => MESSAGES.githubFriendsUi(PRIMARY_LANGUAGE);
const MAX_LOGIN = 39;
const COPIED_MS = 1500;
/** Invite links copied from this list last a week, like the Invite link tab's default. */
const INVITE_DAYS = 7;

type RowBusy = "connecting" | "sent" | "copied" | { error: string };

const time = (ms: number): string =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

export function mountGithubFriends(
  api: GithubFriendsApi,
  opts: { onMessage?(login: string): void } = {},
): GithubFriends {
  const root = el("div", "ghf");
  let data: GithubPeople | undefined;
  let which: "followers" | "following" = "followers";
  let query = "";
  let seq = 0;
  const busy = new Map<string, RowBusy>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  // --- tools: search and the Followers/Following switch (built once) ----------------------------
  const tools = el("div", "ghf-tools");
  const search = el("label", "ghf-search");
  const input = el("input", "ghf-search-input");
  input.type = "search";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = T().searchPlaceholder;
  input.setAttribute("aria-label", T().searchAria);
  input.dataset["k"] = "ghf-search";
  input.addEventListener("input", () => {
    query = input.value.trim().toLowerCase();
    renderList();
  });
  search.append(icon("search", 14), input);

  const seg = el("div", "ghf-seg");
  seg.setAttribute("role", "radiogroup");
  seg.setAttribute("aria-label", T().listAria);
  const segButtons = (["followers", "following"] as const).map((k) => {
    const b = el("button", "ghf-seg-btn");
    b.type = "button";
    b.setAttribute("role", "radio");
    b.dataset["k"] = `ghf-${k}`;
    b.dataset["list"] = k;
    b.addEventListener("click", () => {
      which = k;
      renderTools();
      renderList();
    });
    b.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      which = which === "followers" ? "following" : "followers";
      renderTools();
      renderList();
      seg.querySelector<HTMLElement>(`[data-list="${which}"]`)?.focus();
    });
    seg.append(b);
    return b;
  });
  tools.append(search, seg);

  const listHost = el("div", "ghf-body");
  const foot = el("div", "ghf-foot");
  const info = el("span", "ghf-foot-ico");
  info.append(icon("info", 15));
  info.setAttribute("aria-hidden", "true");
  const footText = el("span");
  footText.append(el("b", undefined, T().footBold), T().footRest);
  foot.append(info, footText);
  const live = el("span", "addp-sr");
  live.setAttribute("aria-live", "polite");
  root.append(tools, listHost, foot, live);

  function renderTools(): void {
    const t = T();
    const counts = { followers: data?.followers ?? 0, following: data?.following ?? 0 };
    for (const b of segButtons) {
      const k = b.dataset["list"] as "followers" | "following";
      const on = k === which;
      b.classList.toggle("ghf-seg-btn--on", on);
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1;
      const n = el("span", "ghf-n", String(counts[k]));
      b.replaceChildren(k === "followers" ? t.followers : t.following, n);
    }
  }

  // --- rows ------------------------------------------------------------------------------------
  const contactOf = (r: GithubPersonRow): ContactState | undefined => r.contact;

  function rowAction(r: GithubPersonRow, login: string): HTMLElement {
    const t = T();
    const state = busy.get(r.login.toLowerCase());
    const contact = contactOf(r);
    if (contact === "active") {
      const m = btn(t.message, () => opts.onMessage?.(r.login), "people-btn ghf-btn--ghost");
      m.dataset["k"] = `ghf-msg-${r.login}`;
      return m;
    }
    if (contact === "blocked") return el("span", "ghf-state", t.blocked);
    if (contact === "pending-outgoing" || state === "sent") {
      const s = el("span", "ghf-state");
      const spin = el("span", "ghf-spin ghf-spin--sm");
      spin.setAttribute("aria-hidden", "true");
      s.append(spin, t.requestSent);
      return s;
    }
    if (r.jarvis === "yes") {
      const b = btn(t.connect, () => connect(r.login), "people-btn people-btn--pri");
      b.dataset["k"] = `ghf-connect-${r.login}`;
      b.setAttribute("aria-label", t.connectAria(`@${login}`));
      b.disabled = state === "connecting";
      return b;
    }
    const copy = btn(
      state === "copied" ? t.copied : t.copyInvite,
      () => copyInvite(r.login),
      "people-btn",
    );
    copy.dataset["k"] = `ghf-copy-${r.login}`;
    copy.setAttribute("aria-label", t.copyInviteAria(`@${login}`));
    return copy;
  }

  function row(r: GithubPersonRow): HTMLElement {
    const t = T();
    const login = cleanText(r.login, MAX_LOGIN);
    const item = el("div", "ghf-row");
    item.setAttribute("role", "listitem");
    const av = avatar(login);
    if (r.jarvis === "yes") {
      const j = el("span", "ghf-j");
      j.setAttribute("aria-hidden", "true");
      j.append(el("i", undefined, "J"));
      av.append(j);
    }
    const who = el("div", "ghf-who");
    const n1 = el("div", "ghf-n1");
    n1.append(bdi(`@${login}`));
    const n2 = el("div", "ghf-n2");
    const contact = contactOf(r);
    if (contact === "active") n2.append(el("span", "ghf-pill ghf-pill--ok", t.connected));
    else if (r.jarvis === "yes") n2.append(el("span", "ghf-pill ghf-pill--on", t.onJarvis));
    n2.append(
      el(
        "span",
        undefined,
        contact === "pending-incoming" ? t.asksYou : t.relation(r.follower, r.following),
      ),
    );
    who.append(n1, n2);
    item.append(av, who, rowAction(r, login));
    const state = busy.get(r.login.toLowerCase());
    if (typeof state === "object") {
      const err = el("div", "people-error ghf-row-error", state.error);
      err.setAttribute("role", "alert");
      const wrap = el("div", "ghf-row-wrap");
      wrap.append(item, err);
      return wrap;
    }
    return item;
  }

  function section(title: string, rows: GithubPersonRow[]): HTMLElement[] {
    if (rows.length === 0) return [];
    const head = el("div", "ghf-sec");
    head.append(el("span", undefined, title), el("span", "ghf-sec-n", String(rows.length)));
    const list = el("div", "ghf-list");
    list.setAttribute("role", "list");
    list.setAttribute("aria-label", title);
    list.append(...rows.map(row));
    return [head, list];
  }

  function renderList(): void {
    const t = T();
    const out: HTMLElement[] = [];
    const d = data;
    if (d === undefined || d.state === "idle" || (d.state === "loading" && d.people.length === 0)) {
      const sec = el("div", "ghf-sec");
      sec.append(el("span", undefined, t.loading), spinner());
      out.push(sec);
      rebuildKeepFocus(listHost, out);
      return;
    }
    if (d.state === "signed-out") {
      out.push(el("div", "ghf-empty", t.signedOut));
      rebuildKeepFocus(listHost, out);
      return;
    }
    if (d.state === "error" && d.people.length === 0) {
      const box = el("div", "ghf-empty");
      const retry = btn(t.retry, () => load(true), "people-btn");
      retry.dataset["k"] = "ghf-retry";
      box.append(el("div", undefined, t.githubFailed), retry);
      out.push(box);
      rebuildKeepFocus(listHost, out);
      return;
    }
    if (d.state === "checking") {
      const sec = el("div", "ghf-sec ghf-checking");
      sec.setAttribute("role", "status");
      sec.append(el("span", undefined, t.checking), spinner());
      out.push(sec);
    }
    if (d.error === "rate-limited") {
      out.push(
        el(
          "div",
          "ghf-note",
          t.rateLimited(d.rateLimitedUntil === undefined ? undefined : time(d.rateLimitedUntil)),
        ),
      );
    }
    const inList = d.people.filter((r) => (which === "followers" ? r.follower : r.following));
    const shown = inList.filter((r) => query === "" || r.login.toLowerCase().includes(query));
    const byLogin = (a: GithubPersonRow, b: GithubPersonRow) =>
      a.login.toLowerCase() < b.login.toLowerCase() ? -1 : 1;
    const on = shown.filter((r) => r.jarvis === "yes" || r.contact === "active").sort(byLogin);
    // Not looked at yet (still checking, or the rate limit stopped the run): not "not on Jarvis".
    const unchecked = shown.filter((r) => !on.includes(r) && r.jarvis === "unknown").sort(byLogin);
    const off = shown.filter((r) => !on.includes(r) && r.jarvis !== "unknown").sort(byLogin);
    out.push(
      ...section(t.onJarvis, on),
      ...section(t.notOnJarvis, off),
      ...section(t.notChecked, unchecked),
    );
    if (shown.length === 0 && d.state !== "checking") {
      const empty = el("div", "ghf-empty");
      if (inList.length > 0) empty.textContent = t.noMatch;
      else {
        empty.append(
          el("h3", undefined, t.emptyTitle),
          el("div", undefined, which === "followers" ? t.emptyFollowers : t.emptyFollowing),
        );
      }
      out.push(empty);
    }
    rebuildKeepFocus(listHost, out);
  }

  function spinner(): HTMLElement {
    const s = el("span", "ghf-spin");
    s.setAttribute("aria-hidden", "true");
    return s;
  }

  // --- actions ---------------------------------------------------------------------------------
  const later = (fn: () => void, ms: number): void => {
    const h = setTimeout(() => {
      timers.delete(h);
      fn();
    }, ms);
    timers.add(h);
  };

  function connect(login: string): void {
    const id = login.toLowerCase();
    if (busy.get(id) === "connecting") return;
    busy.set(id, "connecting");
    renderList();
    const mine = seq;
    api.collabGithubConnect({ login }).then(
      (r) => {
        if (mine !== seq) return;
        if (r.ok) {
          busy.set(id, "sent");
          live.textContent = T().requestSent;
          if (data) {
            data = {
              ...data,
              people: data.people.map((p) =>
                p.login.toLowerCase() === id ? { ...p, contact: r.contact.state } : p,
              ),
            };
          }
        } else busy.set(id, { error: T().connectFailed(r.reason) });
        renderList();
      },
      () => {
        if (mine !== seq) return;
        busy.set(id, { error: T().connectFailed("github-unreachable") });
        renderList();
      },
    );
  }

  /** One invite per person per dialog session: copying again re-copies the same link rather than
   *  minting another (an invite is single use, so two people never share one). */
  const invites = new Map<string, Promise<{ uri: string }>>();
  function copyInvite(login: string): void {
    const id = login.toLowerCase();
    const mine = seq;
    let made = invites.get(id);
    if (made === undefined) {
      made = api.collabCreateInvite({ ttlDays: INVITE_DAYS });
      invites.set(id, made);
      made.catch(() => {
        if (invites.get(id) === made) invites.delete(id);
      });
    }
    made
      .then((m) => navigator.clipboard.writeText(m.uri))
      .then(
        () => {
          if (mine !== seq) return;
          busy.set(id, "copied");
          live.textContent = T().copied;
          renderList();
          later(() => {
            if (busy.get(id) === "copied") busy.delete(id);
            if (mine === seq) renderList();
          }, COPIED_MS);
        },
        () => {
          if (mine !== seq) return;
          busy.set(id, { error: MESSAGES.addPersonUi(PRIMARY_LANGUAGE).copyFailed });
          renderList();
        },
      );
  }

  function apply(next: GithubPeople): void {
    data = next;
    // A row's own "sent" gives way to what the contact list now says.
    for (const p of next.people) {
      const id = p.login.toLowerCase();
      if (busy.get(id) === "sent" && p.contact !== undefined) busy.delete(id);
    }
    renderTools();
    renderList();
  }

  function load(refresh: boolean): void {
    const mine = seq;
    api.collabGithubPeople(refresh ? { refresh: true } : undefined).then(
      (p) => {
        if (mine === seq) apply(p);
      },
      () => {
        if (mine !== seq) return;
        apply({
          state: "error",
          people: data?.people ?? [],
          followers: data?.followers ?? 0,
          following: data?.following ?? 0,
          checked: 0,
          total: 0,
          error: "github",
        });
      },
    );
  }

  api.onCollabGithub((event) => {
    if (event.type === "people") apply(event.people);
  });

  renderTools();
  renderList();

  return {
    element: root,
    show: () => load(false),
    reset() {
      seq++;
      busy.clear();
      invites.clear();
      for (const h of timers) clearTimeout(h);
      timers.clear();
      query = "";
      input.value = "";
      which = "followers";
      live.textContent = "";
      renderTools();
      renderList();
    },
    focusTarget: () => input,
  };
}
