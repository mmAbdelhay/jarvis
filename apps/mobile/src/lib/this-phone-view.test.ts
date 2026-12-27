import { describe, expect, it } from "vitest";
import type { ThisPhoneState } from "./this-phone-controller";
import {
  gigabytes,
  linuxWaitKey,
  packState,
  primaryAction,
  statusKey,
  serviceLabel,
} from "./this-phone-view";

const base: ThisPhoneState = {
  loaded: true,
  linux: { status: "not-installed" },
  paired: false,
  keepRunning: false,
  packs: { installed: [], broken: [] },
  chosen: [],
};

describe("what the screen says and offers", () => {
  it("offers the install, then continuing, then start, stop", () => {
    expect(primaryAction(base)).toBe("install");
    expect(primaryAction({ ...base, linux: { status: "stopped", version: "1" } })).toBe("continue");
    const paired = { ...base, paired: true };
    expect(primaryAction({ ...paired, linux: { status: "stopped", version: "1" } })).toBe("start");
    expect(primaryAction({ ...paired, linux: { status: "running", version: "1" } })).toBe("stop");
    expect(primaryAction({ ...base, linux: { status: "running", version: "1" } })).toBe("continue");
  });

  it("offers nothing while a step runs", () => {
    expect(primaryAction({ ...base, busy: "pairing" })).toBeUndefined();
  });

  it("names the state", () => {
    expect(statusKey(base)).toBe("thisPhone.state.notInstalled");
    expect(statusKey({ ...base, busy: "signing-in" })).toBe("thisPhone.busy.signing-in");
    expect(statusKey({ ...base, linux: { status: "running", version: null } })).toBe(
      "thisPhone.state.running",
    );
  });

  it("writes sizes in gigabytes, or megabytes when small", () => {
    expect(gigabytes(1_572_864)).toBe("\u20661.5 GB\u2069");
    expect(gigabytes(314_368)).toBe("\u2066307 MB\u2069");
    expect(gigabytes(undefined)).toBe("—");
  });
});

describe("a pack's state", () => {
  const adding = {
    ...base,
    linux: {
      status: "installing" as const,
      phase: "unpack" as const,
      done: 1,
      total: 2,
      version: "1",
      pack: "go",
    },
  };

  it("is read from the image first, then from what was chosen", () => {
    expect(packState(base, "go")).toBe("available");
    expect(packState({ ...base, chosen: ["go"] }, "go")).toBe("missing");
    expect(packState({ ...base, packs: { installed: ["go"], broken: [] } }, "go")).toBe(
      "installed",
    );
    expect(packState({ ...base, packs: { installed: [], broken: ["go"] } }, "go")).toBe("broken");
    expect(packState(adding, "go")).toBe("adding");
    expect(packState(adding, "php")).toBe("available");
  });

  it("does not call adding a pack installing Linux", () => {
    expect(statusKey(adding)).toBe("thisPhone.state.addingPack");
  });
});

describe("serviceLabel", () => {
  it("names the known services and leaves the rest", () => {
    expect(serviceLabel("mysql")).toEqual({ title: "MySQL", use: "thisPhone.service.database" });
    expect(serviceLabel("constructor")).toEqual({ title: "constructor" });
  });
});

describe("linuxWaitKey", () => {
  const paired = { ...base, paired: true };
  it("names an install, a start and a stop, and nothing once Linux runs", () => {
    expect(linuxWaitKey({ ...paired, busy: "installing" })).toBe("thisPhone.state.installing");
    expect(
      linuxWaitKey({ ...paired, linux: { status: "running", version: "1" }, busy: "starting" }),
    ).toBe("thisPhone.busy.starting");
    expect(linuxWaitKey({ ...paired, linux: { status: "stopped", version: "1" } })).toBe(
      "thisPhone.banner.stopped",
    );
    expect(linuxWaitKey({ ...paired, linux: { status: "running", version: "1" } })).toBeUndefined();
    expect(linuxWaitKey({ ...paired, loaded: false })).toBeUndefined();
    expect(linuxWaitKey(undefined)).toBeUndefined();
  });
});
