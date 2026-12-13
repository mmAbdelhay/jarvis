// The phone's chat-markup / emoji-data / chat-schedule are copies of the laptop's renderer
// modules (the phone imports no desktop code). These tests load the laptop's files and prove the
// copies behave the same over the same inputs, so the two cannot drift apart unnoticed.
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as phone from "./chat-markup";
import * as phoneEmoji from "./emoji-data";
import * as phoneSchedule from "./chat-schedule";

const RENDERER = fileURLToPath(new URL("../../../../packages/desktop/renderer/", import.meta.url));
// A variable specifier: tsc does not follow it, so the phone's program never includes desktop code.
// biome-ignore lint/suspicious/noExplicitAny: the laptop's modules are loaded by path, untyped.
const load = (name: string): Promise<any> => import(/* @vite-ignore */ `${RENDERER}${name}.ts`);

const SAMPLES = [
  "plain text",
  "**bold** and _italic_ and __under__ and ~~strike~~",
  "`code` and ```ts\nconst a = 1\n``` after",
  "- one\n- two\n\n1. first\n2. second",
  "> quoted line\n> second\nnormal",
  "[label](https://example.com/a?b=1) https://jarvis.dev/x. @gaber-agent hi @me",
  "[bad](javascript:alert(1)) <b>not html</b> :tada: **unclosed",
  "mixed **bold _nested_ text** end",
  "",
  "x".repeat(9000),
  "hello\njarvis-todo:abc123\nbye",
  "jarvis-todo:only\njarvis-x-y:1",
];

describe("chat-markup parity with the laptop", () => {
  it("parses every sample to the same tree", async () => {
    const desk = await load("chat-markup");
    for (const text of SAMPLES) {
      expect(phone.parseMarkup(text), text.slice(0, 40)).toEqual(desk.parseMarkup(text));
      expect(phone.plainText(text)).toBe(desk.plainText(text));
    }
  });
  it("hides marker lines the same way", async () => {
    const desk = await load("chat-markup");
    for (const text of ["a\njarvis-todo:x\nb", "jarvis-todo:x", "jarvis-Bad:x", "plain"]) {
      expect(phone.hideMarkerLines(text)).toBe(desk.hideMarkerLines(text));
      expect(phone.isMarkersOnly(text)).toBe(desk.isMarkersOnly(text));
    }
  });
  it("agrees on links, gif lines, agent replies, attachments, formats and mentions", async () => {
    const desk = await load("chat-markup");
    for (const h of [
      "https://a.dev/x",
      "http://u:p@a.dev",
      "ftp://a",
      "javascript:1",
      `https://a.dev/${"x".repeat(3000)}`,
    ]) {
      expect(phone.safeHref(h)).toBe(desk.safeHref(h));
    }
    const gif = "[GIF 200x100] https://media2.giphy.com/media/x/giphy.gif";
    expect(phone.parseGifLine(gif)).toEqual(desk.parseGifLine(gif));
    expect(phone.parseGifLine("[GIF 200x100] https://evil.example/x.gif")).toBeUndefined();
    const reply = "[Agent reply abcdefgh12]\nit is fine";
    expect(phone.parseAgentReply(reply)).toEqual(desk.parseAgentReply(reply));
    const att = `📎 pic.png [att:${"a".repeat(64)}]`;
    expect(phone.parseAttachmentLine(att)).toEqual(desk.parseAttachmentLine(att));
    for (const f of ["b", "i", "u", "s", "code", "pre", "quote", "ul", "ol", "link"] as const) {
      expect(phone.applyFormat("hello world", 0, 5, f)).toEqual(
        desk.applyFormat("hello world", 0, 5, f),
      );
      expect(phone.applyFormat("a\nb", 0, 3, f)).toEqual(desk.applyFormat("a\nb", 0, 3, f));
    }
    expect(phone.mentionQuery("hi @ga", 6)).toEqual(desk.mentionQuery("hi @ga", 6));
  });
});

describe("emoji-data parity", () => {
  it("has the same emoji, search and shortcodes", async () => {
    const desk = await load("emoji-data");
    expect(phoneEmoji.EMOJIS).toEqual(desk.EMOJIS);
    expect(phoneEmoji.DEFAULT_FREQUENT).toEqual(desk.DEFAULT_FREQUENT);
    expect(phoneEmoji.searchEmoji("heart")).toEqual(desk.searchEmoji("heart"));
    expect(phoneEmoji.replaceShortcodes("go :tada: now")).toBe(
      desk.replaceShortcodes("go :tada: now"),
    );
  });
});

describe("chat-schedule parity", () => {
  it("has the same quick picks, grid and time steps", async () => {
    const desk = await load("date-time-picker");
    const now = new Date(2026, 11, 6, 13, 7).getTime();
    expect(phoneSchedule.quickPickTimes(now)).toEqual(desk.quickPickTimes(now));
    expect(phoneSchedule.monthGrid(2026, 11, 1)).toEqual(desk.monthGrid(2026, 11, 1));
    for (const t of ["9", "9:30", "0930", "21:05", "25:00", "x", "٩:٣٠"]) {
      expect(phoneSchedule.parseTime(t), t).toBe(desk.parseTime(t));
    }
    for (const m of [0, 7, 15, 1435]) {
      expect(phoneSchedule.stepTime(m, 1)).toBe(desk.stepTime(m, 1));
      expect(phoneSchedule.stepTime(m, -1)).toBe(desk.stepTime(m, -1));
      expect(phoneSchedule.formatTime(m)).toBe(desk.formatTime(m));
    }
    expect(phoneSchedule.TIME_STEP_MIN).toBe(desk.TIME_STEP_MIN);
  });
});
