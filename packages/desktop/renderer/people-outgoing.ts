// People thread: system cards for what I sent a contact's agent ("To @x's agent: …", "Edit for
// @x: …") with its state and, once their agent replied, the reply. Bodies come from workBody on
// demand; everything is untrusted text: cleanText, capped, textContent only.
import type { WorkOutgoing } from "../src/core/collab-work.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { cleanText } from "./collab-text.js";
import { type Ctx, at, el, isolate, lc } from "./people-shared.js";

const MAX_SHOWN = 5;
const MAX_TEXT = 300;
const MAX_REPLY = 2_000;
const TO = () => MESSAGES.peopleOutgoingUi(PRIMARY_LANGUAGE);

export type PeopleOutgoing = {
  cards(login: string): HTMLElement[];
  /** Replaces the list; the caller renders. */
  set(next: WorkOutgoing[]): void;
};

export function createOutgoing(ctx: Ctx): PeopleOutgoing {
  const { s } = ctx;
  const inFlight = new Set<string>();
  /** Keys whose body failed or was missing: not retried until the key changes (state or reply). */
  const failed = new Set<string>();
  const keyOf = (o: WorkOutgoing): string => `${o.id}:${o.state}:${o.hasReply === true}`;

  const fetchBody = (o: WorkOutgoing): void => {
    const key = keyOf(o);
    if (s.outBodies.has(key) || inFlight.has(key) || failed.has(key)) return;
    inFlight.add(key);
    ctx.api.workBody({ id: o.id }).then(
      (b) => {
        inFlight.delete(key);
        if (b !== undefined) {
          s.outBodies.set(key, b);
          ctx.render();
        } else failed.add(key);
      },
      () => {
        inFlight.delete(key);
        failed.add(key);
      },
    );
  };

  return {
    set(next) {
      s.outgoing = next;
      const live = new Set(next.map(keyOf));
      for (const k of [...s.outBodies.keys()]) if (!live.has(k)) s.outBodies.delete(k);
      for (const k of [...failed]) if (!live.has(k)) failed.delete(k);
    },

    cards(login) {
      const mine = s.outgoing
        .filter((o) => lc(o.login) === lc(login))
        .sort((a, b) => b.at - a.at)
        .slice(0, MAX_SHOWN)
        .reverse();
      return mine.map((o) => {
        const who = isolate(at(o.login));
        const withText = o.kind === "agent-msg" || o.kind === "request";
        const body = withText ? s.outBodies.get(keyOf(o)) : undefined;
        if (withText) fetchBody(o);
        const what =
          o.kind === "agent-msg"
            ? TO().toAgent(who, cleanText(body?.text ?? "", MAX_TEXT))
            : o.kind === "request"
              ? TO().requestTo(who, cleanText(body?.text ?? o.title ?? "", MAX_TEXT))
              : TO().editFor(who, cleanText(o.title ?? "", MAX_TEXT));
        const box = el("div", "people-out-card");
        const line = el("div", "people-system");
        line.append(
          el("span", "people-system-dot"),
          el("span", "people-ellipsis", what),
          el("span", "people-muted", TO().states[o.state] ?? o.state),
        );
        box.append(line);
        // Never a silent drop: their Jarvis's refusal, or no answer at all, is said plainly.
        if (o.state === "refused" || o.state === "no-answer") {
          const note = el(
            "div",
            "people-bad people-out-note",
            o.state === "refused" ? TO().refused(who, o.detail ?? "") : TO().noAnswer(who),
          );
          box.append(note);
        }
        if (body?.reply !== undefined && body.reply !== "") {
          const reply = el("pre", "people-out-reply", cleanText(body.reply, MAX_REPLY));
          reply.dir = "auto";
          box.append(reply);
        }
        if (o.detail !== undefined && o.state !== "refused") {
          box.append(el("div", "people-muted", cleanText(o.detail, MAX_TEXT)));
        }
        return box;
      });
    },
  };
}
