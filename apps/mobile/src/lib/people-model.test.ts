import type { Contact } from "@jarvis/core";
import { describe, expect, it } from "vitest";
import type { ChatSummary } from "./chat-store";
import type { ProjectRooms } from "./rooms-store";
import { peopleEmpty, peopleSections } from "./people-model";

const contact = (login: string, state: Contact["state"] = "active", name?: string): Contact => ({
  login,
  displayLogin: login,
  ...(name === undefined ? {} : { name }),
  fp: "fp",
  mbox: "m",
  state,
  roles: {},
  addedAt: 1,
});
const conv = (
  id: string,
  kind: "direct" | "group",
  members: string[],
  extra = {},
): ChatSummary => ({
  id,
  kind,
  members,
  unread: 0,
  threadUnread: 0,
  unreachable: [],
  cantReach: [],
  ...extra,
});
const rooms: ProjectRooms[] = [
  {
    project: "shared",
    key: "k1",
    remote: [
      {
        host: "alice",
        status: "ready",
        restartAgents: false,
        rooms: [{ id: "r1", title: "Auth refactor", lastActivity: "", lastSeq: 0, closed: false }],
      },
    ],
  },
];

describe("peopleSections", () => {
  const input = {
    contacts: [
      contact("bob", "active", "Bob Test"),
      contact("sara"),
      contact("alice"),
      contact("eve", "blocked"),
      contact("zed", "pending-incoming"),
    ],
    presence: { bob: "online", sara: "offline" } as const,
    conversations: [
      conv("c1", "direct", ["me", "bob"], { last: { from: "bob", at: 50, text: "hi" }, unread: 2 }),
      conv("g1", "group", ["me", "bob", "sara"], { title: "Shared pairing" }),
    ],
    rooms,
    self: "me",
  };

  it("leaves thread replies out of a conversation's own unread pill", () => {
    const s = peopleSections({
      ...input,
      conversations: [
        conv("c1", "direct", ["me", "bob"], { unread: 7, threadUnread: 2 }),
        conv("g1", "group", ["me", "bob", "sara"], { unread: 3, threadUnread: 3 }),
      ],
    });
    expect(s.direct[0]?.unread).toBe(5);
    expect(s.groups[0]?.unread).toBe(0);
  });

  it("matches presence case-insensitively", () => {
    const s = peopleSections({
      ...input,
      contacts: [contact("Bob"), contact("sara")],
      presence: { bob: "online", SARA: "online" } as const,
    });
    expect(s.direct.map((d) => [d.login, d.online])).toEqual([
      ["Bob", true],
      ["sara", true],
    ]);
  });

  it("splits Direct, Groups and Rooms, and drops blocked and incoming", () => {
    const s = peopleSections(input);
    expect(s.direct.map((d) => d.login)).toEqual(["bob", "alice", "sara"]);
    expect(s.direct[0]).toMatchObject({
      online: true,
      conv: "c1",
      unread: 2,
      last: { mine: false },
    });
    expect(s.direct.find((d) => d.login === "alice")?.projects).toEqual(["shared"]);
    expect(s.groups).toEqual([
      expect.objectContaining({ conv: "g1", title: "Shared pairing", members: ["bob", "sara"] }),
    ]);
    expect(s.rooms).toEqual([
      expect.objectContaining({ title: "Auth refactor", host: "alice", projectKey: "k1" }),
    ]);
  });

  it("filters every section by the search, case-insensitive, ignoring a leading @", () => {
    const s = peopleSections({ ...input, query: "@SAR" });
    expect(s.direct.map((d) => d.login)).toEqual(["sara"]);
    expect(s.groups.map((g) => g.conv)).toEqual(["g1"]);
    expect(s.rooms).toEqual([]);
    const byRoom = peopleSections({ ...input, query: "auth" });
    expect(byRoom.direct).toEqual([]);
    expect(byRoom.rooms.map((r) => r.roomId)).toEqual(["r1"]);
    // A person matches by the project they host rooms in.
    expect(peopleSections({ ...input, query: "shared" }).direct.map((d) => d.login)).toEqual([
      "alice",
    ]);
  });

  it("keeps a 1:1 with someone no longer a contact", () => {
    const s = peopleSections({
      ...input,
      contacts: [],
      conversations: [conv("c2", "direct", ["me", "old"])],
    });
    expect(s.direct).toEqual([
      expect.objectContaining({ login: "old", conv: "c2", online: false }),
    ]);
  });
});

describe("peopleEmpty", () => {
  const none = { contacts: [], requests: [], conversations: [], rooms: [] };
  it("tells signed out from no contacts", () => {
    expect(peopleEmpty({ ...none, signedIn: false })).toBe("signed-out");
    expect(peopleEmpty({ ...none, signedIn: true })).toBe("no-contacts");
    expect(peopleEmpty({ ...none, signedIn: undefined })).toBeUndefined();
    expect(peopleEmpty({ ...none, signedIn: true, contacts: [contact("bob")] })).toBeUndefined();
    expect(peopleEmpty({ ...none, signedIn: true, contacts: [contact("eve", "blocked")] })).toBe(
      "no-contacts",
    );
  });
});
