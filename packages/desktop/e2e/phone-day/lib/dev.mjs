// A morning's acme work already done, for the scenes that start after it: a branch with a fix
// and an open pull request.
import { HOMES, sh } from "./world.mjs";

export function branchWithPr(day) {
  sh(
    `cd ~/work/shop; git checkout -qb fix/total; sed -i 's/a - b/a + b/' src/total.js;
     git commit -qam 'fix: add, not subtract'; git push -q -u origin fix/total`,
  );
  day.prApi.pulls.push({
    repo: "acme/shop",
    head: "fix/total",
    title: "fix: add, not subtract",
    author: "alex",
    number: 1,
    url: "https://github.com/acme/shop/pull/1",
    state: "OPEN",
    reviewDecision: "",
    reviews: [],
    checks: [{ name: "tests", status: "COMPLETED", conclusion: "SUCCESS" }],
  });
  return `${HOMES.laptop}/work/shop`;
}
