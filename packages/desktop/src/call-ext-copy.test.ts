import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// The desktop renderer cannot import @jarvis/wire at runtime (no bundler), so it keeps a copy
// of the call-extras wire format; the phone uses the wire one. They must stay identical.
const body = (url: string): string =>
  readFileSync(new URL(url, import.meta.url), "utf8")
    .split("\n")
    .slice(3)
    .join("\n");

it("desktop/src/call-ext.ts is byte-identical to wire/src/call-ext.ts after the header", () => {
  expect(body("./call-ext.ts")).toBe(body("../../wire/src/call-ext.ts"));
});
