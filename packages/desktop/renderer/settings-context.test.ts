// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import type { JarvisConfig } from "../src/config.js";
import { contextList } from "../src/project-context.js";
import { prepareContextSettings, renderContextSettings } from "./settings-context.js";

it("puts each Add row last in its parent and keeps editing independent of the workspace", () => {
  document.body.innerHTML = `<select id="workspace-project"><option>Shop</option></select>
    <div id="settings-context-tree"></div><div id="settings-projects"></div>
    <button id="settings-project-add"></button><div id="settings-context-title"></div>`;
  const config: Pick<JarvisConfig, "projects" | "contexts"> = { projects: { Shop: "/dev/shop" } };
  const stub = () => document.createElement("div");
  prepareContextSettings(config);
  const draw = (): boolean =>
    renderContextSettings({
      config,
      browse: stub,
      changed: draw,
      projectRow: stub,
      connections: stub,
    });
  expect(draw()).toBe(true);
  const nav = document.getElementById("settings-context-tree")!;
  const actions = Array.from(nav.querySelectorAll<HTMLButtonElement>(".scope-add"));
  expect(actions.map((b) => b.textContent)).toEqual([
    "Add environment",
    "Add project",
    "Add organization",
  ]);
  for (const button of actions) expect(button.parentElement?.lastElementChild).toBe(button);
  const toggle = nav.querySelector<HTMLButtonElement>('[aria-label="Collapse Shop"]')!;
  toggle.click();
  expect(actions[0]?.parentElement?.hidden).toBe(true);
  expect(actions[1]?.parentElement?.hidden).toBe(false);
  toggle.click();
  const proto = HTMLDialogElement.prototype;
  Object.defineProperty(proto, "showModal", { configurable: true, value: vi.fn() });
  Object.defineProperty(proto, "close", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.dispatchEvent(new Event("close"));
    },
  });
  actions[0]?.click();
  const name = document.querySelector<HTMLInputElement>("dialog input")!;
  const submit = document.querySelector<HTMLButtonElement>("dialog button[type=submit]")!;
  name.value = " default ";
  submit.click();
  expect(document.querySelector("dialog [role=alert]")?.textContent).toContain("unique");
  name.value = "Production";
  name.dispatchEvent(new Event("input"));
  submit.click();
  expect(document.getElementById("settings-context-title")?.textContent).toBe("Production");
  expect((document.getElementById("workspace-project") as HTMLSelectElement).value).toBe("Shop");
  expect(Object.values(config.projects)).toEqual(["/dev/shop", "/dev/shop"]);
  expect(config.contexts && contextList(config.contexts)[1]?.environment.production).toBe(true);
});
