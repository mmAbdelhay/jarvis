// Contract for the phone chat view's light markdown tokens.
import { describe, expect, it } from "vitest";
import { parseChatText } from "./chat-text";

describe("parseChatText", () => {
  it("bold, code and text inlines", () => {
    expect(parseChatText("a **b** `c` d")).toEqual([
      {
        kind: "para",
        inlines: [
          { kind: "text", text: "a " },
          { kind: "bold", text: "b" },
          { kind: "text", text: " " },
          { kind: "code", text: "c" },
          { kind: "text", text: " d" },
        ],
      },
    ]);
  });
  it("numbered and bulleted lists", () => {
    expect(parseChatText("1. one\n2. **two**")).toEqual([
      {
        kind: "list",
        ordered: true,
        items: [
          { marker: "1.", inlines: [{ kind: "text", text: "one" }] },
          { marker: "2.", inlines: [{ kind: "bold", text: "two" }] },
        ],
      },
    ]);
    expect(parseChatText("- a\n* b")).toEqual([
      {
        kind: "list",
        ordered: false,
        items: [
          { marker: "•", inlines: [{ kind: "text", text: "a" }] },
          { marker: "•", inlines: [{ kind: "text", text: "b" }] },
        ],
      },
    ]);
  });
  it("fenced code block kept raw", () => {
    expect(parseChatText("```ts\nconst x = `**`;\n```")).toEqual([
      { kind: "codeBlock", text: "const x = `**`;" },
    ]);
  });
  it("marks a diff block so it is coloured", () => {
    expect(parseChatText("```diff\n-a\n+b\n```")).toEqual([
      { kind: "codeBlock", text: "-a\n+b", diff: true },
    ]);
  });
  it("bare https link trims trailing punctuation", () => {
    expect(parseChatText("see https://claude.ai/x.")).toEqual([
      {
        kind: "para",
        inlines: [
          { kind: "text", text: "see " },
          { kind: "link", text: "https://claude.ai/x", url: "https://claude.ai/x" },
          { kind: "text", text: "." },
        ],
      },
    ]);
  });
  it("markdown link with https", () => {
    expect(parseChatText("[canvas](https://claude.ai/a)")).toEqual([
      { kind: "para", inlines: [{ kind: "link", text: "canvas", url: "https://claude.ai/a" }] },
    ]);
  });
  it("javascript: and http: are not links", () => {
    const text = "javascript:alert(1) http://example.com [x](file:/a) data:text/plain,hi";
    expect(parseChatText(text)).toEqual([{ kind: "para", inlines: [{ kind: "text", text }] }]);
  });
  it("unclosed markers stay literal", () => {
    expect(parseChatText("**a `b")).toEqual([
      { kind: "para", inlines: [{ kind: "text", text: "**a `b" }] },
    ]);
  });
  it("empty input", () => {
    expect(parseChatText("")).toEqual([]);
  });
  it("preserves paragraph newlines and splits blocks", () => {
    expect(parseChatText("a\nb\n \nc\n- d\n1. e")).toEqual([
      { kind: "para", inlines: [{ kind: "text", text: "a\nb" }] },
      { kind: "para", inlines: [{ kind: "text", text: "c" }] },
      {
        kind: "list",
        ordered: false,
        items: [{ marker: "•", inlines: [{ kind: "text", text: "d" }] }],
      },
      {
        kind: "list",
        ordered: true,
        items: [{ marker: "1.", inlines: [{ kind: "text", text: "e" }] }],
      },
    ]);
  });
  it("keeps code opaque and delimiters on the same line", () => {
    expect(parseChatText("`**x** https://a`\n**x\ny**")).toEqual([
      {
        kind: "para",
        inlines: [
          { kind: "code", text: "**x** https://a" },
          { kind: "text", text: "\n**x\ny**" },
        ],
      },
    ]);
  });
  it("requires single backticks and non-empty bold", () => {
    expect(parseChatText("``x`` ****")).toEqual([
      { kind: "para", inlines: [{ kind: "text", text: "``x`` ****" }] },
    ]);
  });
});

describe("headings and rules (session transcripts)", () => {
  it("a --- line is a rule, not text", () => {
    expect(parseChatText("above\n\n---\n\nbelow")).toEqual([
      { kind: "para", inlines: [{ kind: "text", text: "above" }] },
      { kind: "rule" },
      { kind: "para", inlines: [{ kind: "text", text: "below" }] },
    ]);
    expect(parseChatText("***")).toEqual([{ kind: "rule" }]);
    expect(parseChatText("___")).toEqual([{ kind: "rule" }]);
    expect(parseChatText("- - -")).toEqual([{ kind: "rule" }]);
  });
  it("a rule right after a paragraph line still ends the paragraph", () => {
    expect(parseChatText("title\n---\nbody").map((b) => b.kind)).toEqual(["para", "rule", "para"]);
  });
  it("# headings carry their level and inline formatting", () => {
    expect(parseChatText("## The **plan**")).toEqual([
      {
        kind: "heading",
        level: 2,
        inlines: [
          { kind: "text", text: "The " },
          { kind: "bold", text: "plan" },
        ],
      },
    ]);
    // Not a heading: no space after the hashes, or seven of them.
    expect(parseChatText("#hashtag")[0]?.kind).toBe("para");
    expect(parseChatText("####### seven")[0]?.kind).toBe("para");
  });
  it("a list marker line is still a list, and ** pairs are bold, never raw", () => {
    expect(parseChatText("- one\n- two")[0]?.kind).toBe("list");
    const para = parseChatText("This is **important**.")[0];
    expect(para).toMatchObject({ kind: "para" });
    expect(JSON.stringify(para)).not.toContain("**");
  });
});

describe("links with credentials", () => {
  it("are shown as text, never as links", () => {
    const [block] = parseChatText(
      "[x](https://github.com@evil.example/a) https://a:b@evil.example",
    );
    expect(block?.kind === "para" && block.inlines.some((i) => i.kind === "link")).toBe(false);
    const [ok] = parseChatText("[x](https://github.com/a)");
    expect(ok?.kind === "para" && ok.inlines.some((i) => i.kind === "link")).toBe(true);
  });
});
