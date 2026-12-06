// The People view's right column: who they are, roles per project, what you share, calls, and
// Remove / Block / Unblock. The group variant lists its members.
import type { Role } from "@jarvis/core";
import { cleanText } from "./collab-text.js";
import { icon } from "./collab-icons.js";
import { avatar, bdi } from "./collab-ui.js";
import { contactDisplay, contactLine } from "./status-ui.js";
import {
  type Ctx,
  T,
  at,
  btn,
  clock,
  contactOf,
  dayLabel,
  displayName,
  el,
  groupName,
  iconBtn,
  isSelf,
  lc,
  online,
  pathBdi,
  selectedConv,
} from "./people-shared.js";

const MAX_CALLS = 5;
const ROLE_CHOICES: Array<Role | ""> = [
  "",
  "viewer",
  "chat",
  "agent-chat",
  "propose-edits",
  "live-edit",
];

export function createProfile(ctx: Ctx): { el: HTMLElement; render(): void } {
  const { s } = ctx;
  const root = el("aside", "people-profile");

  const contactAction = (run: () => Promise<void>): void => {
    s.profileError = undefined;
    run()
      .catch(() => ctx.fail(T().failed, "profile"))
      .finally(() => void ctx.reloadContacts());
  };

  const removeContact = (login: string, shown: string): void => {
    if (!window.confirm(T().confirmRemove(at(shown)))) return;
    contactAction(async () => {
      await ctx.api.collabRemoveContact({ login });
      if (s.selection?.kind === "direct" && s.selection.login === login) s.selection = undefined;
    });
  };

  const sharedRooms = (login: string): Array<{ title: string; project: string }> => {
    const out: Array<{ title: string; project: string }> = [];
    for (const e of s.rooms) {
      if (e.hosted?.members.some((m) => lc(m) === login)) {
        for (const r of e.hosted.rooms)
          out.push({ title: r.title || e.project, project: e.project });
      }
      for (const remote of e.remote) {
        if (lc(remote.host) === login) {
          for (const r of remote.rooms)
            out.push({ title: r.title || e.project, project: e.project });
        }
      }
    }
    return out;
  };

  const heading = (text: string): HTMLElement => el("div", "people-lbl", text);

  const render = (): void => {
    const sel = s.selection;
    root.hidden = !s.profileOpen || sel === undefined;
    root.replaceChildren();
    if (root.hidden || sel === undefined) return;
    if (s.profileError !== undefined) {
      const err = el("div", "people-error", s.profileError);
      err.setAttribute("role", "alert");
      root.append(err);
    }
    if (sel.kind === "group") {
      const g = selectedConv(s);
      if (g === undefined) return;
      const name = el("div", "people-profile-name");
      name.append(bdi(groupName(s, g)));
      root.append(name);
      for (const m of g.members.filter((x) => !isSelf(s, x))) {
        const row = el("div", "people-prow");
        row.append(avatar(m, { size: "sm", status: contactDisplay(m, online(s, m)) }), bdi(at(m)));
        root.append(row);
      }
      return;
    }
    const c = contactOf(s, sel.login);
    if (c === undefined) return;
    const isOn = online(s, c.login);

    const top = el("div", "people-profile-top");
    const nm = el("div", "people-profile-id");
    const nameEl = el("div", "people-profile-name");
    nameEl.append(bdi(displayName(c)));
    const sub = el("div", "people-muted");
    // A presence status replaces plain "online": "Out of office · 🌴 Back on Sunday".
    const line = contactLine(c.login, isOn);
    sub.append(bdi(at(c.displayLogin)), " · ");
    if (line !== undefined) sub.append(bdi(line));
    else sub.append(isOn ? T().online : T().offlineNever);
    nm.append(nameEl, sub);
    top.append(
      avatar(c.login, { name: c.name, size: "lg", status: contactDisplay(c.login, isOn) }),
      nm,
    );
    root.append(top);

    if (c.state === "blocked") {
      const box = el("div", "people-blocked");
      const title = el("div", "people-profile-name");
      title.append(bdi(at(c.displayLogin)), ` ${T().blockedTitle}`);
      box.append(
        title,
        el("div", "people-muted", T().blockedBody),
        btn(T().unblock, () => contactAction(() => ctx.api.collabUnblock({ login: c.login }))),
        btn(
          T().removeContact,
          () => removeContact(c.login, c.displayLogin),
          "people-btn people-btn--danger",
        ),
      );
      root.append(box);
      return;
    }

    // Keys are checked on GitHub when the link is made, so every active contact is verified.
    const fp = el("div", "people-fp");
    const verified = el("div", "people-verified");
    verified.append(icon("shield", 15), T().verified);
    const fpRow = el("div", "people-fp-row");
    const short = c.fp.length > 20 ? `${c.fp.slice(0, 13)}…${c.fp.slice(-5)}` : c.fp;
    fpRow.append(
      el("span", "people-lbl", T().key),
      el("span", "mono people-fp-text", short),
      iconBtn(
        T().copyFingerprint,
        "copy",
        () => {
          void navigator.clipboard?.writeText(c.fp).catch(() => undefined);
        },
        14,
      ),
    );
    fp.append(verified, fpRow);
    root.append(fp);

    const roles = el("div", "people-roles");
    roles.append(heading(T().rolePerProject));
    for (const p of s.projects) {
      const row = el("div", "people-role-row");
      const sel2 = el("select", "people-control people-role-select");
      sel2.setAttribute("aria-label", `${T().rolePerProject}: ${p.name}`);
      for (const r of ROLE_CHOICES) {
        const o = el("option", undefined, r === "" ? T().roleNone : T().roleLabel(r));
        o.value = r;
        sel2.append(o);
      }
      sel2.value = c.roles[p.key] ?? "";
      sel2.addEventListener("change", () =>
        contactAction(() =>
          ctx.api.collabSetRole({
            login: c.login,
            projectId: p.key,
            role: sel2.value === "" ? null : (sel2.value as Role),
          }),
        ),
      );
      const label = el("span", "mono people-role-name", cleanText(p.name, 40));
      label.dir = "ltr";
      row.append(label, sel2);
      roles.append(row);
    }
    roles.append(el("div", "people-muted", T().roleHint));
    root.append(roles);

    // The other way round: what they let me do on their projects (their `grants`).
    const theirs = el("div", "people-roles people-grants");
    theirs.append(heading(T().grantsLetYou(at(c.displayLogin))));
    const granted = s.grants[c.login] ?? [];
    if (granted.length === 0) theirs.append(el("div", "people-muted", T().grantsLetYouNone));
    for (const g of granted) {
      const row = el("div", "people-role-row");
      const label = el("span", "mono people-role-name", cleanText(g.name, 40));
      label.dir = "ltr";
      row.append(label, el("span", "people-muted", T().grantPlain(g.role)));
      theirs.append(row);
    }
    root.append(theirs);

    const together = el("div", "people-together");
    together.append(heading(T().together));
    let any = false;
    for (const o of s.owned) {
      if (!o.participants.some((p) => lc(p.login) === c.login && p.state === "joined")) continue;
      any = true;
      const row = el("div", "people-card");
      const path = pathBdi(o.files[0] ?? o.project, 40);
      path.classList.add("people-ellipsis");
      row.append(el("span", "people-system-dot"), el("span", undefined, T().liveSession), path);
      together.append(row);
    }
    for (const r of sharedRooms(c.login)) {
      any = true;
      const row = el("button", "people-card");
      row.type = "button";
      const glyph = el("span");
      glyph.append(icon("hash", 15));
      const name = bdi(cleanText(r.title, 60));
      name.classList.add("people-ellipsis");
      row.append(glyph, name);
      row.addEventListener("click", () => ctx.opts.onOpenRoom?.(r.project));
      together.append(row);
    }
    if (any) root.append(together);
    root.append(ctx.shares.section(c));

    const callsBox = el("div", "people-calls");
    callsBox.append(heading(T().calls));
    const mine = s.history
      .filter((h) => lc(h.peer) === c.login)
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, MAX_CALLS);
    if (mine.length === 0) callsBox.append(el("div", "people-muted", T().noCalls));
    for (const h of mine) {
      const minutes = Math.max(1, Math.round((h.endedAt - h.startedAt) / 60_000));
      const line = T().callLine(h.direction, h.outcome, h.kind === "video", minutes);
      const row = el("div", "people-call-row");
      row.append(
        el("span", line.missed ? "people-bad" : undefined, line.text),
        el("span", "mono people-muted", `${dayLabel(h.startedAt)} ${clock(h.startedAt)}`),
      );
      callsBox.append(row);
    }
    if (mine.length > 0) {
      callsBox.append(btn(T().seeAllCalls, () => ctx.showCalls(c.login), "people-link"));
    }
    root.append(callsBox);

    const actions = el("div", "people-actions");
    actions.append(
      btn(T().remove, () => removeContact(c.login, c.displayLogin)),
      btn(
        T().block,
        () => {
          if (!window.confirm(T().confirmBlock(at(c.displayLogin)))) return;
          contactAction(() => ctx.api.collabBlock({ login: c.login }));
        },
        "people-btn people-btn--danger",
      ),
    );
    root.append(actions);
  };

  return { el: root, render };
}
