import { describe, expect, it } from "vitest";
import { type Draft, edit, EMPTY_DRAFT, insertInto, putBack, sentDraft } from "./compose-draft";

const typed = (value: string): Draft => edit(EMPTY_DRAFT, value);

describe("text put into the compose box from outside", () => {
  it("fills an empty field", () => {
    expect(insertInto(EMPTY_DRAFT, { text: "git pull", alone: true })).toMatchObject({
      value: "git pull",
      kept: [],
    });
  });

  it("adds a prompt after what was typed", () => {
    expect(insertInto(typed("look at this "), { text: "Review it" }).value).toBe(
      "look at this Review it",
    );
  });

  it("keeps the typed message aside for a command, and gives it back once sent", () => {
    const held = insertInto(typed("my long message"), { text: "/compact", alone: true });
    expect(held).toMatchObject({ value: "/compact", kept: ["my long message"] });
    expect(sentDraft(held, "/compact")).toMatchObject({ value: "my long message", kept: [] });
  });

  it("swaps one untouched chip for another without keeping it", () => {
    const first = insertInto(typed("hello"), { text: "/compact", alone: true });
    expect(insertInto(first, { text: "/clear", alone: true })).toMatchObject({
      value: "/clear",
      kept: ["hello"],
    });
  });

  it("loses nothing when an edited chip is followed by another", () => {
    const edited = edit(insertInto(typed("hello"), { text: "/model", alone: true }), "/model opus");
    const next = insertInto(edited, { text: "/clear", alone: true });
    expect(next.kept).toEqual(["hello", "/model opus"]);
    expect(putBack(putBack(next))).toMatchObject({ value: "hello /model opus", kept: [] });
  });

  it("puts the message back on request, dropping only an untouched chip", () => {
    const held = insertInto(typed("hello"), { text: "/compact", alone: true });
    expect(putBack(held)).toMatchObject({ value: "hello", kept: [] });
    expect(putBack(edit(held, "more")).value).toBe("hello more");
  });

  it("does not offer a message back that was sent while the chip was tapped", () => {
    const during = insertInto(typed("hello"), { text: "/compact", alone: true });
    expect(sentDraft(during, "hello")).toMatchObject({ value: "/compact", kept: [] });
  });

  it("keeps text typed after a send began", () => {
    expect(sentDraft(typed("newer"), "older").value).toBe("newer");
  });
});
