// @vitest-environment jsdom
import {
  agentReplyText as coreAgentReplyText,
  attachmentLine as coreAttachmentLine,
  gifLine as coreGifLine,
  parseAttachmentLine as coreParseAttachmentLine,
  parseGifLine as coreParseGifLine,
} from "@jarvis/core";
import { describe, expect, it, vi } from "vitest";
import {
  parseAgentReply,
  applyFormat,
  hideMarkerLines,
  isMarkersOnly,
  parseAttachmentLine,
  MARKUP_MAX_CHARS,
  MAX_NODES,
  mentionQuery,
  parseGifLine,
  parseInline,
  parseMarkup,
  plainText,
  renderMarkup,
  safeHref,
  slashQuery,
} from "./chat-markup.js";

const render = (text: string, onLink = vi.fn(), self = "me"): HTMLDivElement => {
  const host = document.createElement("div");
  host.append(renderMarkup(text, { self, onLink }));
  return host;
};
const tags = (host: Element): string[] =>
  [...host.querySelectorAll("*")].map((e) => e.tagName.toLowerCase());

describe("chat markup: rendering peer text safely", () => {
  it("never turns HTML or script in a message into elements", () => {
    const evil = [
      "<script>alert(1)</script>",
      '<img src=x onerror="alert(1)">',
      "<a href='javascript:alert(1)'>x</a>",
      "**<b onclick=alert(1)>bold</b>**",
      "> <iframe src=//evil></iframe>",
      "- <svg onload=alert(1)>",
      "```\n</pre><script>x</script>\n```",
      "[x](javascript:alert(1))",
      "`<style>*{display:none}</style>`",
    ];
    for (const text of evil) {
      const host = render(text);
      for (const t of tags(host)) {
        expect([
          "p",
          "strong",
          "em",
          "u",
          "s",
          "code",
          "pre",
          "blockquote",
          "ul",
          "ol",
          "li",
          "br",
          "a",
          "span",
          "bdi",
        ]).toContain(t);
      }
      expect(host.querySelector("script,img,iframe,svg,style")).toBeNull();
      for (const e of host.querySelectorAll("*")) {
        for (const a of e.getAttributeNames()) {
          expect(["class", "dir", "href", "rel", "title", "start"]).toContain(a);
        }
      }
      // What they wrote is still shown, as text.
      if (text.includes("<")) expect(host.textContent).toContain("<");
      else expect(host.textContent).toContain("javascript:");
    }
  });

  it("refuses javascript:, data: and other links, and credentials", () => {
    for (const bad of [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "data:text/html,<script>",
      "file:///etc/passwd",
      "jarvis://invite#x",
      "https://user:pw@example.com/",
      "vbscript:x",
    ]) {
      expect(safeHref(bad)).toBeUndefined();
      const host = render(`[click](${bad})`);
      expect(host.querySelector("a")).toBeNull();
    }
    expect(safeHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
  });

  it("opens a link through the caller, never by navigating", () => {
    const onLink = vi.fn();
    const host = render(
      "see https://example.com/docs. and [the PR](https://github.com/x/y/pull/1)",
      onLink,
    );
    const links = [...host.querySelectorAll("a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "https://example.com/docs",
      "https://github.com/x/y/pull/1",
    ]);
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    links[1]?.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(onLink).toHaveBeenCalledWith("https://github.com/x/y/pull/1");
  });

  it("renders bold, italic, underline, strike, code, quotes, lists and code blocks", () => {
    const host = render(
      "**Looks good.** _two_ __three__ ~~four~~ *five* `x = 1`\n- keep UDP\n- timeout\n1. one\n2. two\n> firewalls\n```ts\nconst a = 1;\n```",
    );
    expect(host.querySelector("strong")?.textContent).toBe("Looks good.");
    expect([...host.querySelectorAll("em")].map((e) => e.textContent)).toEqual(["two", "five"]);
    expect(host.querySelector("u")?.textContent).toBe("three");
    expect(host.querySelector("s")?.textContent).toBe("four");
    expect(host.querySelector("code")?.textContent).toBe("x = 1");
    expect([...host.querySelectorAll("ul li")].map((e) => e.textContent)).toEqual([
      "keep UDP",
      "timeout",
    ]);
    expect([...host.querySelectorAll("ol li")].map((e) => e.textContent)).toEqual(["one", "two"]);
    expect(host.querySelector("blockquote")?.textContent).toBe("firewalls");
    expect(host.querySelector("pre")?.textContent).toBe("const a = 1;");
  });

  it("highlights mentions, ours apart", () => {
    const host = render("thanks @Me and @bob, not me@mail.com");
    const m = [...host.querySelectorAll(".chat-mention")];
    expect(m.map((e) => e.textContent)).toEqual(["@me", "@bob"]);
    expect(m[0]?.classList.contains("chat-mention--me")).toBe(true);
    expect(m[1]?.classList.contains("chat-mention--me")).toBe(false);
  });

  it("leaves snake_case and lone markers alone", () => {
    expect(plainText("my_var_name and 2 * 3 * 4")).toBe("my_var_name and 2 * 3 * 4");
    expect(render("my_var_name").querySelector("em")).toBeNull();
  });

  it("strips bidi and invisible characters from what it shows", () => {
    const host = render("a‮evil​");
    expect(host.textContent).toBe("aevil");
  });

  it("caps nesting and the number of nodes", () => {
    const deep = `${"**_~~__".repeat(10)}x${"__~~_**".repeat(10)}`;
    const depth = (nodes: ReturnType<typeof parseInline>, d = 0): number =>
      Math.max(d, ...nodes.map((n) => ("c" in n ? depth(n.c, d + 1) : d)));
    expect(depth(parseInline(deep))).toBeLessThanOrEqual(5);
    const many = "`a` ".repeat(MAX_NODES + 500);
    const blocks = parseMarkup(many);
    const count =
      blocks[0]?.t === "p" ? (blocks[0].lines[0] ?? []).filter((n) => n.t === "code").length : 0;
    expect(count).toBe(MAX_NODES);
  });
});

describe("chat markup: attachment lines match the core", () => {
  it("parses what the core writes, and refuses what it refuses", () => {
    const line = coreAttachmentLine({ name: "a b.pdf", sha256: "e".repeat(64) });
    expect(parseAttachmentLine(line)).toEqual(coreParseAttachmentLine(line));
    for (const bad of ["📎 x [att:zz]", `x 📎 a [att:${"e".repeat(64)}]`]) {
      expect(parseAttachmentLine(bad)).toBeUndefined();
      expect(coreParseAttachmentLine(bad)).toBeUndefined();
    }
  });
  it("renders :shortcodes: as emoji, linear and outside code", () => {
    const host = render(":joy: :+1: `:fire:` :unknown: http://x.dev:80:");
    expect(host.textContent).toBe("😂 👍 :fire: :unknown: http://x.dev:80:");
  });
});

describe("chat markup: GIF lines match the core", () => {
  it("accepts and refuses what @jarvis/core does", () => {
    const url = "https://media2.giphy.com/media/abc/giphy.gif";
    const line = coreGifLine({ url, width: 480, height: 270 });
    expect(parseGifLine(line)).toEqual(coreParseGifLine(line));
    for (const bad of [
      "[GIF 10x10] https://evil.com/x.gif",
      "[GIF 10x10] http://media2.giphy.com/x.gif",
      `hi ${line}`,
      "[GIF 0x1] https://media2.giphy.com/x.gif",
    ]) {
      expect(parseGifLine(bad)).toBeUndefined();
      expect(coreParseGifLine(bad)).toBeUndefined();
    }
  });
});

describe("chat markup: composer helpers", () => {
  it("wraps and unwraps a selection", () => {
    const a = applyFormat("say hi now", 4, 6, "b");
    expect(a).toEqual({ value: "say **hi** now", start: 6, end: 8 });
    expect(applyFormat(a.value, a.start, a.end, "b")).toEqual({
      value: "say hi now",
      start: 4,
      end: 6,
    });
    expect(applyFormat("x", 0, 1, "s").value).toBe("~~x~~");
    expect(applyFormat("x", 0, 1, "code").value).toBe("`x`");
  });
  it("prefixes and un-prefixes lines", () => {
    const l = applyFormat("one\ntwo", 0, 7, "ol");
    expect(l.value).toBe("1. one\n2. two");
    expect(applyFormat(l.value, 0, l.value.length, "ol").value).toBe("one\ntwo");
    expect(applyFormat("a", 0, 0, "quote").value).toBe("> a");
    expect(applyFormat("a", 0, 0, "ul").value).toBe("- a");
  });
  it("makes a link and a code block", () => {
    const l = applyFormat("docs", 0, 4, "link");
    expect(l.value).toBe("[docs](https://)");
    expect(l.value.slice(l.start, l.end)).toBe("https://");
    expect(applyFormat("x", 1, 1, "pre").value).toBe("x\n```\n\n```");
  });
  it("finds the mention and command being typed", () => {
    expect(mentionQuery("thanks @Moh", 11)).toEqual({ at: 7, query: "moh" });
    expect(mentionQuery("mail me@x", 9)).toBeUndefined();
    expect(slashQuery("/ca", 3)).toBe("ca");
    expect(slashQuery("hi /ca", 6)).toBeUndefined();
  });
});

describe("chat markup: adversarial input stays fast (linear parsing)", () => {
  const cases: Record<string, string> = {
    star: "*x ".repeat(5400),
    under: "_x ".repeat(5400),
    tilde: "~~x ".repeat(4000),
    dstar: "**x ".repeat(4000),
    mixed: "*_~".repeat(5400),
    ticks: "`a ".repeat(5400),
    opens: "*".repeat(16000),
    links: "[a](https://x.dev/".repeat(900),
    urls: "http://http://".repeat(1100),
    parens: `https://x.dev/${")".repeat(2000)} `.repeat(7),
    nesting: "**_~~__a ".repeat(1700),
    mentions: "@a@b ".repeat(3200),
    lines: "*x\n".repeat(5400),
  };
  it.each(Object.entries(cases))("%s renders and flattens within budget", (_name, text) => {
    const t0 = performance.now();
    const host = document.createElement("div");
    host.append(renderMarkup(text, { onLink: () => undefined }));
    plainText(text);
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(host.textContent?.length ?? 0).toBeGreaterThan(0);
  });
  it("is linear without the safety net too (one 16 KB line)", () => {
    for (const unit of ["*x ", "_x ", "~~x ", "**x ", "*_~", "`a "]) {
      const t0 = performance.now();
      parseInline(unit.repeat(Math.floor(16_000 / unit.length)));
      expect(performance.now() - t0).toBeLessThan(500);
    }
  });

  it("shows everything past the markup limit as plain text", () => {
    const text = `${"a".repeat(MARKUP_MAX_CHARS)}**not bold**`;
    const host = render(text);
    expect(host.querySelector("strong")).toBeNull();
    expect(host.textContent).toContain("**not bold**");
  });
});

describe("agent reply lines", () => {
  it("reads what @jarvis/core writes, and nothing else", () => {
    expect(parseAgentReply(coreAgentReplyText("msg_ABCDEFGH1234", "Done.\nSee PR"))).toEqual({
      msg: "msg_ABCDEFGH1234",
      reply: "Done.\nSee PR",
    });
    expect(parseAgentReply("[Agent reply x] hi")).toBeUndefined();
    expect(parseAgentReply("hello [Agent reply msg_ABCDEFGH1234]\nhi")).toBeUndefined();
  });
});

describe("marker lines", () => {
  it("are hidden in the parsed tree, plain text and rendered bubble", () => {
    expect(hideMarkerLines("a\njarvis-todo:x1\nb")).toBe("a\nb");
    expect(plainText("Shared a todo\njarvis-todo:x1")).toBe("Shared a todo");
    expect(render("Shared a todo\njarvis-todo:x1").textContent).toBe("Shared a todo");
    expect(render("jarvis-todo:x1").textContent).toBe("");
    expect(plainText("jarvis-todo:x1")).toBe("");
    expect(isMarkersOnly("jarvis-todo:x1\njarvis-a:b")).toBe(true);
    expect(isMarkersOnly("hello")).toBe(false);
  });
});
