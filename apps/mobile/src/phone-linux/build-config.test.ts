import { afterEach, expect, test, vi } from "vitest";
import {
  networkSecurityXml,
  setLegacyPackaging,
  useNetworkSecurityConfig,
} from "../../plugins/android-phone-linux.cjs";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function config(aoTest: string) {
  vi.stubEnv("JARVIS_AO_TEST", aoTest);
  vi.resetModules();
  return (await import("../../app.config")).default;
}

test("a normal build keeps the app's own identity", async () => {
  const built = await config("");
  expect([built.name, built.scheme, built.android?.package]).toEqual([
    "Jarvis",
    "jarvis",
    "dev.jarvis.mobile",
  ]);
});

test("JARVIS_AO_TEST=1 builds a separate app that installs beside it", async () => {
  const built = await config("1");
  expect([built.name, built.scheme, built.android?.package]).toEqual([
    "Jarvis AO test",
    "jarvis-ao",
    "dev.jarvis.mobile.ao",
  ]);
});

test("native libraries are unpacked to disk", () => {
  const set = setLegacyPackaging([
    { type: "property", key: "expo.useLegacyPackaging", value: "false" },
  ]);
  expect(set).toEqual([{ type: "property", key: "expo.useLegacyPackaging", value: "true" }]);
});

test("plain http is allowed to loopback only", () => {
  const release = networkSecurityXml(false);
  expect(release).toContain('<domain includeSubdomains="false">127.0.0.1</domain>');
  expect(release).not.toContain("base-config");
  expect(networkSecurityXml(true)).toContain("base-config");
  const manifest = useNetworkSecurityConfig({ manifest: { application: [{ $: {} }] } });
  expect(manifest.manifest.application[0]?.$).toEqual({
    "android:networkSecurityConfig": "@xml/network_security_config",
  });
});
