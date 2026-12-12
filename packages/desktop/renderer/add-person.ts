// The Add person dialog (design/collab/Add-Person.dc.html, tabs from
// design/collab/beta2/github-friends.html): "From GitHub" (github-friends.ts) first, then
// "Invite link": invite someone on the left, paste an invite on the right. Mounted ONCE (a scrim
// on <body>) and opened/closed; it never remounts.
//
// A pasted invite and the name inside it come from another person: textContent only, logins in
// <bdi>, and the exact text that was previewed is what gets accepted. The QR code and the
// "Starting role" row on the board have no backend and are left out.
import { formatClock } from "./chat-prefs.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { cleanText } from "./collab-text.js";
import { avatar, bdi } from "./collab-ui.js";
import { icon } from "./collab-icons.js";
import { createModal, rebuildKeepFocus } from "./collab-modal.js";
import { type GithubFriendsApi, mountGithubFriends } from "./github-friends.js";
import { btn, el } from "./people-shared.js";

export type AddPersonApi = Pick<
  RendererApi,
  "collabCreateInvite" | "collabPreviewInvite" | "collabAcceptInvite"
> &
  GithubFriendsApi;
export type AddPerson = {
  /** No argument: the From GitHub tab. `create` / `paste`: the Invite link tab, focused on its
   *  left or right side. */
  open(focus?: "create" | "paste"): void;
  close(): void;
  isOpen(): boolean;
};

const T = () => MESSAGES.addPersonUi(PRIMARY_LANGUAGE);
/** 1 hour, 24 hours, 7 days: collabCreateInvite takes fractional days (0 < ttl <= 30). */
const EXPIRY_DAYS = [1 / 24, 1, 7] as const;
const DEFAULT_EXPIRY = 2;
const CHECK_DELAY_MS = 250;
const COPIED_MS = 1500;

type Preview =
  | { kind: "idle" }
  | { kind: "checking" }
  | {
      kind: "ok";
      uri: string;
      login: string;
      name: string | undefined;
      fp: string;
      exp: number;
    }
  | { kind: "failed"; text: string }
  | { kind: "sent"; who: string; connected: boolean };

/** `SHA256:Hn2c…7aLp`: the head and tail are enough to recognise a key by eye. */
function shortFp(fp: string): string {
  return fp.length <= 20 ? fp : `${fp.slice(0, 14)}…${fp.slice(-4)}`;
}

/** A login the invite claims (best effort, display only) for the "@login" in a failure. */
function claimedLogin(uri: string): string {
  try {
    const body = uri.slice(uri.indexOf("#") + 1).split(".")[0] ?? "";
    const parsed: unknown = JSON.parse(atob(body.replace(/-/g, "+").replace(/_/g, "/")));
    if (typeof parsed === "object" && parsed !== null && "login" in parsed) {
      const login = (parsed as { login: unknown }).login;
      if (
        typeof login === "string" &&
        /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(login)
      ) {
        return `@${login}`;
      }
    }
  } catch {
    // Unreadable: the generic wording below.
  }
  return T().thatPerson;
}

const when = (ms: number): string =>
  `${new Date(ms).toLocaleDateString([], { day: "numeric", month: "short" })}, ${formatClock(ms)}`;

export function mountAddPerson(
  api: AddPersonApi,
  opts: { onMessage?(login: string): void } = {},
): AddPerson {
  const scrim = el("div", "addp-scrim");
  scrim.hidden = true;
  const dialog = el("section", "addp");
  dialog.setAttribute("aria-labelledby", "addp-title");
  scrim.append(dialog);
  document.body.append(scrim);

  let expiryIdx = DEFAULT_EXPIRY;
  let invite: { uri: string; exp: number } | undefined;
  let creating = false;
  let leftError: string | undefined;
  let copied = false;
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let preview: Preview = { kind: "idle" };
  let busy = false;
  let createSeq = 0;
  let checkSeq = 0;
  let checkTimer: ReturnType<typeof setTimeout> | undefined;

  const input = el("input", "addp-input mono collab-control");
  input.type = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.id = "addp-paste";
  input.placeholder = T().pastePlaceholder;

  const left = el("div", "addp-col");
  const right = el("div", "addp-col");
  let copyButton: HTMLButtonElement | undefined;

  const modal = createModal({
    host: scrim,
    dialog,
    hostKey: "add-person",
    onClose: () => {
      // Late answers for a closed dialog are dropped by their sequence number.
      createSeq++;
      checkSeq++;
      clearTimeout(checkTimer);
      clearTimeout(copiedTimer);
      github.reset();
    },
    fallbackFocus: () => document.getElementById("nav-people"),
  });

  const copyText = async (text: string, onError: (message: string) => void): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      onError(T().copyFailed);
      return false;
    }
  };

  // --- left: create ---------------------------------------------------------------------------
  /** Only ever called from the Create invite link button: opening or resizing never mints one. */
  const create = (): void => {
    const seq = ++createSeq;
    invite = undefined;
    leftError = undefined;
    creating = true;
    renderLeft();
    api
      .collabCreateInvite({ ttlDays: EXPIRY_DAYS[expiryIdx] ?? 7 })
      .then(
        (made) => {
          if (seq !== createSeq) return;
          invite = made;
        },
        () => {
          if (seq !== createSeq) return;
          leftError = T().createFailed;
        },
      )
      .finally(() => {
        if (seq !== createSeq) return;
        creating = false;
        renderLeft();
      });
  };

  function renderLeft(): void {
    const t = T();
    const head = el("div");
    head.append(el("div", "addp-lbl", t.inviteHeading), el("div", "addp-sub", t.inviteBody));

    const seg = el("div", "addp-seg");
    seg.setAttribute("role", "radiogroup");
    seg.setAttribute("aria-label", t.expiryAria);
    t.expiry.forEach((label, i) => {
      const b = el("button", `addp-seg-btn${i === expiryIdx ? " addp-seg-btn--on" : ""}`, label);
      b.type = "button";
      b.dataset["k"] = `seg${i}`;
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(i === expiryIdx));
      b.addEventListener("click", () => {
        if (i === expiryIdx) return;
        expiryIdx = i;
        // A shown link was made for the old expiry: drop it, and make the next one on request.
        createSeq++;
        invite = undefined;
        creating = false;
        leftError = undefined;
        renderLeft();
      });
      seg.append(b);
    });
    const expiry = el("div", "addp-field-group");
    expiry.append(el("span", "addp-field-label", t.expiryLabel), seg);

    const link = el("div", "addp-link");
    link.textContent = invite?.uri ?? (creating ? t.creating : "");
    if (invite !== undefined) link.title = invite.uri;
    link.setAttribute("aria-label", t.linkAria);
    const field = el("div", "addp-field");
    field.append(link);

    const uri = invite?.uri;
    const hasLink = invite !== undefined;
    const makeButton = btn(
      hasLink ? t.createNewLink : t.createLink,
      create,
      hasLink ? "people-btn addp-wide" : "people-btn people-btn--pri addp-wide",
    );
    makeButton.dataset["k"] = "create";
    makeButton.disabled = creating;
    copyButton = btn(
      "",
      () => {
        if (uri === undefined) return;
        void copyText(uri, (m) => {
          leftError = m;
          renderLeft();
        }).then((ok) => {
          if (!ok) return;
          copied = true;
          leftError = undefined;
          renderLeft();
          clearTimeout(copiedTimer);
          copiedTimer = setTimeout(() => {
            copied = false;
            if (modal.isOpen()) renderLeft();
          }, COPIED_MS);
        });
      },
      "people-btn people-btn--pri addp-wide",
    );
    copyButton.dataset["k"] = "copy";
    copyButton.append(icon("copy", 15), copied ? t.copied : t.copyLink);
    copyButton.disabled = uri === undefined;
    copyButton.hidden = uri === undefined;

    const note = el("span", "addp-note");
    if (invite !== undefined) {
      const [before = "", after = ""] = t.signedNote("\u0000").split("\u0000");
      note.append(before, el("span", "mono", when(invite.exp)), after);
    }
    const box = el("div", "addp-linkbox");
    box.append(field, ...(hasLink ? [copyButton, makeButton] : [makeButton, copyButton]), note);

    const parts: HTMLElement[] = [head, expiry, box];
    if (leftError !== undefined) {
      const err = el("div", "people-error", leftError);
      err.setAttribute("role", "alert");
      parts.push(err);
    }
    const live = el("span", "addp-sr");
    live.setAttribute("aria-live", "polite");
    live.textContent = copied ? t.copied : "";
    parts.push(live);
    rebuildKeepFocus(left, parts);
  }

  // --- right: paste ---------------------------------------------------------------------------
  const check = (uri: string): void => {
    const seq = ++checkSeq;
    preview = { kind: "checking" };
    renderRight();
    api.collabPreviewInvite({ uri }).then(
      (result) => {
        if (seq !== checkSeq) return;
        if (result.ok) {
          preview = {
            kind: "ok",
            uri,
            login: cleanText(result.displayLogin, 39),
            name: result.name === undefined ? undefined : cleanText(result.name, 60),
            fp: result.fp,
            exp: result.exp,
          };
        } else {
          preview = {
            kind: "failed",
            text: T().failure(result.reason, claimedLogin(uri)) ?? T().cantUse,
          };
        }
        renderRight();
      },
      () => {
        if (seq !== checkSeq) return;
        preview = { kind: "failed", text: T().checkFailed };
        renderRight();
      },
    );
  };

  input.addEventListener("input", () => {
    // Any edit invalidates what was checked: only the exact previewed text can be accepted.
    checkSeq++;
    clearTimeout(checkTimer);
    busy = false;
    const uri = input.value.trim();
    if (uri === "") {
      preview = { kind: "idle" };
      renderRight();
      return;
    }
    preview = { kind: "checking" };
    renderRight();
    checkTimer = setTimeout(() => check(uri), CHECK_DELAY_MS);
  });

  const accept = (ok: Extract<Preview, { kind: "ok" }>): void => {
    if (busy) return;
    busy = true;
    const seq = ++checkSeq;
    renderRight();
    api.collabAcceptInvite({ uri: ok.uri }).then(
      (result) => {
        if (seq !== checkSeq) return;
        busy = false;
        if (result.ok) {
          preview = { kind: "sent", who: ok.login, connected: result.contact.state === "active" };
          input.value = "";
        } else {
          preview = {
            kind: "failed",
            text: T().failure(result.reason, `@${ok.login}`) ?? T().cantUse,
          };
        }
        renderRight();
      },
      () => {
        if (seq !== checkSeq) return;
        busy = false;
        preview = { kind: "failed", text: T().acceptFailed };
        renderRight();
      },
    );
  };

  // The paste field is built once: rebuilding it on every keystroke would drop focus.
  const pasteHead = el("div");
  pasteHead.append(el("div", "addp-lbl", T().haveHeading), el("div", "addp-sub", T().haveBody));
  const pasteLabel = el("label", "addp-field-group");
  pasteLabel.htmlFor = "addp-paste";
  pasteLabel.append(el("span", "addp-field-label", T().pasteLabel), input);
  const result = el("div", "addp-result");

  function renderRight(): void {
    const t = T();
    const children: HTMLElement[] = [];

    if (preview.kind === "checking") {
      children.push(el("div", "addp-sub", t.checking));
    } else if (preview.kind === "failed") {
      const err = el("div", "people-error", preview.text);
      err.setAttribute("role", "alert");
      children.push(err);
    } else if (preview.kind === "ok") {
      children.push(identityCard(preview));
      const ask = btn(
        t.askToConnect,
        () => accept(preview as Extract<Preview, { kind: "ok" }>),
        "people-btn people-btn--pri addp-wide addp-push",
      );
      ask.disabled = busy;
      children.push(ask, el("span", "addp-note addp-center", t.askNote));
    } else if (preview.kind === "sent") {
      const done = el("div", "addp-sent");
      done.setAttribute("role", "status");
      const mark = el("span", "addp-sent-ico");
      mark.append(icon("check", 20));
      const line = el("div", "addp-sent-title", preview.connected ? t.connectedTitle : t.sentTitle);
      const body = el("div", "addp-sub");
      if (preview.connected) body.append(bdi(`@${preview.who}`));
      else body.append(bdi(`@${preview.who}`), ` — ${t.sentBody}`);
      done.append(
        mark,
        line,
        body,
        btn(t.done, () => modal.hide(), "people-btn people-btn--pri"),
      );
      children.push(done);
    }
    rebuildKeepFocus(result, children);
  }

  function identityCard(p: Extract<Preview, { kind: "ok" }>): HTMLElement {
    const t = T();
    const card = el("div", "addp-card");
    const id = el("div", "addp-id");
    const who = el("div", "addp-who");
    const title = el("div", "addp-name");
    title.append(bdi(`@${p.login}`));
    if (p.name !== undefined && p.name !== "") {
      const nameEl = bdi(p.name);
      nameEl.className = "addp-realname";
      title.append(" · ", nameEl);
    }
    const ver = el("div", "addp-verified");
    ver.append(icon("check", 14), t.verified);
    who.append(title, ver);
    id.append(avatar(p.login, p.name === undefined ? {} : { name: p.name }), who);

    const rows = el("div", "addp-rows");
    const keyCell = el("span", "mono addp-val");
    keyCell.append(shortFp(p.fp), " ");
    const copyFp = el("button", "people-link", t.copy);
    copyFp.type = "button";
    copyFp.dataset["k"] = "copy-fp";
    copyFp.addEventListener("click", () => {
      void copyText(p.fp, (m) => {
        preview = { kind: "failed", text: m };
        renderRight();
      });
    });
    keyCell.append(copyFp);
    rows.append(
      el("span", "addp-dim", t.key),
      keyCell,
      el("span", "addp-dim", t.expires),
      el("span", "addp-val", t.expiresIn(p.exp - Date.now())),
    );
    card.append(id, rows);
    return card;
  }

  // --- frame ----------------------------------------------------------------------------------
  const github = mountGithubFriends(api, {
    onMessage: (login) => {
      modal.hide();
      opts.onMessage?.(login);
    },
  });
  const TG = () => MESSAGES.githubFriendsUi(PRIMARY_LANGUAGE);
  type Tab = "github" | "invite";
  let tab: Tab = "github";
  const tabs = el("div", "addp-tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", TG().tabsAria);
  const tabButton = (k: Tab, label: string): HTMLButtonElement => {
    const b = el("button", "addp-tab", label);
    b.type = "button";
    b.id = `addp-tab-${k}`;
    b.setAttribute("role", "tab");
    b.setAttribute("aria-controls", `addp-panel-${k}`);
    b.addEventListener("click", () => select(k));
    b.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End")
        return;
      e.preventDefault();
      const next: Tab =
        e.key === "Home"
          ? "github"
          : e.key === "End"
            ? "invite"
            : k === "github"
              ? "invite"
              : "github";
      select(next);
      (next === "github" ? githubTab : inviteTab).focus();
    });
    return b;
  };
  const githubTab = tabButton("github", TG().tabGithub);
  const inviteTab = tabButton("invite", TG().tabInvite);
  tabs.append(githubTab, inviteTab);
  const githubPanel = el("div", "addp-panel");
  githubPanel.id = "addp-panel-github";
  githubPanel.setAttribute("role", "tabpanel");
  githubPanel.setAttribute("aria-labelledby", "addp-tab-github");
  githubPanel.append(github.element);
  function select(k: Tab): void {
    const changed = k !== tab;
    tab = k;
    for (const [b, on] of [
      [githubTab, k === "github"],
      [inviteTab, k === "invite"],
    ] as const) {
      b.classList.toggle("addp-tab--on", on);
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    }
    githubPanel.hidden = k !== "github";
    body.hidden = k !== "invite";
    // Opening the dialog loads it (open()); switching to it while open loads it here.
    if (k === "github" && changed && modal.isOpen()) github.show();
  }

  const header = el("div", "addp-head");
  const h = el("h2", "addp-title", T().title);
  h.id = "addp-title";
  const close = el("button", "people-ibtn addp-x");
  close.type = "button";
  close.setAttribute("aria-label", T().close);
  close.append(icon("close", 16));
  close.addEventListener("click", () => modal.hide());
  header.append(h, el("span", "addp-dim addp-esc", T().escHint), close);
  const body = el("div", "addp-body");
  body.id = "addp-panel-invite";
  body.setAttribute("role", "tabpanel");
  body.setAttribute("aria-labelledby", "addp-tab-invite");
  right.append(pasteHead, pasteLabel, result);
  body.append(left, right);
  dialog.append(header, tabs, githubPanel, body);
  select("github");
  scrim.addEventListener("mousedown", (event) => {
    if (event.target === scrim) modal.hide();
  });

  return {
    open(focus) {
      if (modal.isOpen()) return;
      preview = { kind: "idle" };
      busy = false;
      copied = false;
      input.value = "";
      renderRight();
      expiryIdx = DEFAULT_EXPIRY;
      invite = undefined;
      creating = false;
      leftError = undefined;
      createSeq++;
      renderLeft();
      select(focus === undefined ? "github" : "invite");
      modal.show(
        focus === undefined
          ? github.focusTarget()
          : focus === "paste"
            ? input
            : (dialog.querySelector<HTMLElement>('[data-k="create"]') ?? null),
      );
      if (focus === undefined) github.show();
    },
    close: () => modal.hide(),
    isOpen: () => modal.isOpen(),
  };
}
