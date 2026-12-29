import { describe, expect, it } from "vitest";
import { detailOf, parseDevices, parsePermission, parseTeams, problemOf } from "./tools.js";

const device = (over: { c?: object; d?: object; h?: object } = {}) => ({
  connectionProperties: { pairingState: "paired", transportType: "wired", ...over.c },
  deviceProperties: { name: "Sam's iPad", developerModeStatus: "enabled", ...over.d },
  hardwareProperties: {
    udid: "00001111-000A11112222333A",
    deviceType: "iPad",
    marketingName: "iPad Pro",
    productType: "iPad8,9",
    reality: "physical",
    ...over.h,
  },
});
const list = (...devices: object[]) => parseDevices(JSON.stringify({ result: { devices } }));

describe("Apple's tools", () => {
  it("reads the signed-in teams without the words Xcode adds", () => {
    const team = { teamID: "ABCDE12345", teamName: "Sam (Personal Team)" };
    const json = JSON.stringify({ one: [{ ...team, isFreeProvisioningTeam: true }], two: [team] });
    expect(parseTeams(json)).toEqual([{ id: "ABCDE12345", name: "Sam", free: false }]);
    expect(parseTeams("no")).toEqual([]);
    expect(parseTeams(JSON.stringify({ one: [{ teamID: "x; rm" }] }))).toEqual([]);
  });

  it("reads the devices that can be reached now", () => {
    const ios = { osVersionNumber: "27.2.1", osBuildUpdate: "24B156" };
    expect(list(device({ d: ios }))).toEqual([
      {
        udid: "00001111-000A11112222333A",
        kind: "iPad",
        name: "Sam's iPad",
        model: "iPad Pro",
        productType: "iPad8,9",
        os: "27.2.1",
        build: "24B156",
        trusted: true,
        developerMode: true,
        wired: true,
      },
    ]);
    expect(list(device({ c: { pairingState: "unpaired" } }))[0]?.trusted).toBe(false);
    expect(list(device({ c: { transportType: "localNetwork" } }))[0]?.wired).toBe(false);
  });

  it("leaves out simulators, watches and devices that are away", () => {
    expect(list(device({ h: { reality: "simulated" } }))).toEqual([]);
    expect(list(device({ h: { deviceType: "appleWatch" } }))).toEqual([]);
    expect(list(device({ c: { transportType: undefined } }))).toEqual([]);
    expect(list(device({ h: { udid: "--help" } }))).toEqual([]);
  });

  it("reads the date, the devices and the certificate of a permission", () => {
    const plist = `<key>DeveloperCertificates</key><array><data>
      aGVsbG8=</data><data>b3RoZXI=</data></array><key>Entitlements</key><dict><key>application-identifier</key>
      <string>ABCDE12345.dev.jarvis.mobile.abcde12345</string></dict>
      <key>ExpirationDate</key><date>2027-01-04T12:23:23Z</date>
      <key>ProvisionedDevices</key><array><string>one</string><string>two</string></array>
      <key>UUID</key><string>u-1</string>`;
    expect(parsePermission(plist)).toEqual({
      uuid: "u-1",
      expires: Date.UTC(2027, 0, 4, 12, 23, 23),
      devices: ["one", "two"],
      certificates: [
        "AAF4C61DDCC5E8A2DABEDE0F3B482CD9AEA9434D",
        "D0941E68DA8F38151FF86A61FC59F7C5CF9FCAA2",
      ],
      appId: "ABCDE12345.dev.jarvis.mobile.abcde12345",
    });
    expect(parsePermission("<plist/>")).toBeUndefined();
  });

  it.each([
    [
      "This device has reached the maximum number of installed apps using a free developer profile",
      "three-apps",
    ],
    [
      "Your maximum App ID limit has been reached. You may create up to 10 App IDs every 7 days.",
      "app-ids",
    ],
    ["error: No Accounts: Add a new account in Accounts settings.", "account"],
    ["because the device was not, or could not be, unlocked", "locked"],
    ["The device disconnected immediately after connecting.", "gone"],
    ["The Internet connection appears to be offline.", "offline"],
    ["something new", "failed"],
  ])("understands %s", (out, why) => {
    expect(problemOf(out)).toBe(why);
  });

  it("keeps addresses and folders out of what is shown", () => {
    const said = detailOf("note\nerror: sam@example.com cannot use /Users/sam/x.app now");
    expect(said).toBe("error: … cannot use … now");
  });
});
