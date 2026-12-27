// The Tracker from the phone: where a feature has got to, then send it to uat with a plan first.
// The repository, its history and GitHub's API are the Tracker's own test fixtures.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { HOMES, jarvisDir, load_, sh, until } from "../lib/world.mjs";

const ENVIRONMENTS = ["dev", "uat", "main"].map((b) => ({
  environment: b === "main" ? "master" : b,
  branch: b,
}));

async function seed() {
  const dist = `${jarvisDir.pkg("platform")}/dist/tracker`;
  const { TrackerService } = await load_(`${dist}/tracker-service.js`);
  const { startFakeHttpServer } = await load_(`${dist}/__fixtures__/github-fake.js`);
  const { createFakeGitHubRepository } = await load_(
    `${dist}/__fixtures__/fake-github-repository.js`,
  );
  const { openDatabase } = await load_(`${dist}/store/database.js`);
  const { setRepositoryEnabled } = await load_(`${dist}/settings/repositories.js`);
  const { trackerDataDirectory } = await load_(`${dist}/store/data-directory.js`);
  sh(`cd ~/work/shop; git checkout -q -b dev; git push -q -u origin dev; git checkout -q -b uat; git push -q -u origin uat;
      git checkout -q dev; git checkout -q -b feat/wallet; echo wallet > wallet.txt; git add -A; git commit -qm 'wallet limits'; git push -q -u origin feat/wallet; git checkout -q main`);
  const tip = (branch) => sh(`git --git-dir=/root/remotes/acme/shop.git rev-parse ${branch}`);
  const server = await startFakeHttpServer();
  const github = await createFakeGitHubRepository("acme", "shop", server);
  // The fake opens a pull request at the head the remote has, as GitHub would.
  const refresh = () => {
    github.branches = Object.fromEntries(
      sh(
        "git --git-dir=/root/remotes/acme/shop.git for-each-ref --format='%(refname:short) %(objectname)' refs/heads",
      )
        .split("\n")
        .map((line) => line.split(" ")),
    );
  };
  refresh();
  setInterval(refresh, 100).unref();
  const now = new Date().toISOString();
  github.setPull({
    number: 1,
    title: "Wallet limits",
    headRef: "feat/wallet",
    headSha: tip("feat/wallet"),
    baseRef: "dev",
    createdAt: now,
    updatedAt: now,
  });

  const dataDirectory = trackerDataDirectory(HOMES.laptop);
  const service = await TrackerService.open({
    platform: "linux",
    dataDirectory,
    githubBaseUrl: server.url,
    baseEnvironment: { ...process.env, HOME: HOMES.laptop },
  });
  const profile = await service.addAccountProfile({
    label: "acme",
    githubLogin: "alex",
    tokenSource: "gh",
    sshHost: "github.com",
    commitName: "Alex Example",
    commitEmail: "alex@example.invalid",
    myIdentities: ["alex"],
  });
  const added = await service.addRepository({
    owner: "acme",
    name: "shop",
    label: "shop",
    accountProfileId: profile.id,
  });
  await service.setRepositoryEnvironments(added.id, ENVIRONMENTS);
  const database = openDatabase(dataDirectory);
  setRepositoryEnabled(database, added.id, true);
  database.close();
  const synced = await service.syncRepository(added.id);
  service.close();
  assert.equal(synced.outcome, "synced", JSON.stringify(synced));
  return { server, github };
}

export default async function (day) {
  // The mirror fetches and pushes over SSH as the account says: this ssh serves the bare remotes.
  writeFileSync(
    "/usr/local/bin/ssh",
    `#!/bin/sh\nfor last; do :; done\ncd /root/remotes && eval "exec $last"\n`,
    { mode: 0o755 },
  );
  const fake = await day.step("a tracked repository with a feature waiting", () => seed());
  await day.startCore("laptop", {
    DAY_TRACKER_API: fake.server.url,
    NODE_OPTIONS: "--import /opt/day/fakes/github-redirect.mjs",
  });
  const phone = await day.step("the app pairs with the laptop", () => day.app("laptop"));
  const feature = await day.step("the phone lists the feature", async () => {
    const list = await until(
      () => phone.call("tracker:listFeatures"),
      (l) => JSON.stringify(l).includes("wallet"),
      30_000,
    );
    const items = Array.isArray(list) ? list : (list.value ?? list.features ?? []);
    const found = items.find((f) => JSON.stringify(f).includes("wallet"));
    assert.ok(found, JSON.stringify(list).slice(0, 400));
    return found;
  });
  const id = feature.id ?? feature.feature?.id;
  await day.step("see which environments it has reached", async () => {
    const report = await phone.call("tracker:getFeatureStatus", id);
    assert.match(JSON.stringify(report), /uat/);
  });
  const plan = await day.step("ask for a plan to send it to uat", async () => {
    const made = await phone.call("tracker:planAction", "send-to-environment", {
      feature: id,
      environment: "uat",
    });
    const value = made.value ?? made;
    assert.ok(value.planId, JSON.stringify(made).slice(0, 500));
    assert.ok(value.steps.length > 0);
    return value;
  });
  await day.step("nothing moved before the plan was confirmed", async () => {
    assert.equal(
      sh("git --git-dir=/root/remotes/acme/shop.git log uat --oneline -- wallet.txt"),
      "",
    );
  });
  await day.step("confirm the plan and the pull request is opened", async () => {
    const started = await phone.call("tracker:confirmPlan", plan.planId);
    const action = await until(
      async () => phone.call("tracker:getAction", (started.value ?? started).actionId),
      (a) => !/running|planned|queued/.test((a.value ?? a).status ?? (a.value ?? a).state ?? ""),
      60_000,
    );
    const value = action.value ?? action;
    assert.match(value.state, /done|succeeded|completed|waiting/, JSON.stringify(value.outcome));
  });
}
