// The other company: PHP tests, a fix in its own account, the page, services.
import assert from "node:assert/strict";
import { HOMES, sh } from "../lib/world.mjs";

export default async function (day) {
  await day.startCore("laptop");
  const phone = await day.step("the app pairs with the laptop", () => day.app("laptop"));
  const terminal = await day.step("open a terminal in the globex project", () =>
    day.openTerminal(phone, "billing"),
  );
  if (!day.tools.php)
    day.skip(
      "real PHP",
      "the image has no PHP: a stand-in runs the same check (set PHONE_DAY_IMAGE to one with PHP)",
    );
  await day.step("the PHP tests fail", async () => {
    await terminal.type("php vendor/bin/phpunit; echo EXIT-$?");
    await terminal.waitFor(/FAILURES[\s\S]*EXIT-1/);
  });
  await day.step("fix it and the tests pass", async () => {
    await terminal.type(
      "sed -i 's/\\$a - \\$b/$a + $b/' src/Total.php && php vendor/bin/phpunit; echo EXIT-$?",
    );
    await terminal.waitFor(/OK \([\s\S]*EXIT-0/);
  });
  await day.step("the globex account is the one that starts here", async () => {
    await terminal.type("claude-globex");
    await terminal.waitFor(/account: globex/);
    await terminal.quit();
  });
  await day.step("start the dev server and read the page", async () => {
    await terminal.type(
      `node -e 'require("http").createServer((q,s)=>s.end("billing page")).listen(8099)' & curl -s --retry 20 --retry-delay 1 --retry-connrefused localhost:8099; echo`,
    );
    await terminal.waitFor(/^billing page/m);
  });
  await day.step("the server keeps running while the app is away", async () => {
    await phone.disconnect();
    await phone.connect();
    assert.equal(sh("curl -s localhost:8099"), "billing page");
  });
  await day.check(
    "the project's changed file can be reviewed without a running Claude",
    async () => {
      await phone.call("sessions:refresh");
      const running = (await phone.call("sessions:list")).find((s) => s.project === "billing");
      const changes = await phone.call("git:changes", running?.id ?? "project:billing");
      assert.match(
        JSON.stringify(changes),
        /Total\.php/,
        "Changes needs a running Claude on the laptop: work done in a terminal has no diff, commit or pull request from the phone",
      );
    },
  );
  day.skip(
    "database and services",
    "the base image has no database pack; the This phone services panel needs one",
  );
  day.skip(
    "the page in the phone browser",
    "needs Chromium on This phone, which the base image does not have",
  );
  await terminal.type("kill %1");
  assert.equal(sh(`cd ${HOMES.laptop}/work/billing; git status --porcelain`).split("\n").length, 1);
}
