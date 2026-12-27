// The fake GitHub's pull requests: what `gh pr …` reads and writes.
import { createServer } from "node:http";

export async function startPrApi(port = 7799) {
  const pulls = [];
  const view = (p) => ({
    number: p.number,
    url: p.url,
    state: p.state,
    title: p.title,
    isDraft: false,
    author: { login: p.author },
    headRefName: p.head,
    headRefOid: "0".repeat(40),
    reviewDecision: p.reviewDecision,
    reviews: p.reviews,
    reviewRequests: [],
    commits: [],
    mergedAt: null,
    closedAt: null,
    isCrossRepository: false,
    statusCheckRollup: p.checks,
  });
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      let found;
      if (req.method === "POST" && url.pathname === "/pulls") {
        const made = JSON.parse(body);
        const number = pulls.length + 1;
        found = {
          ...made,
          number,
          url: `https://github.com/${made.repo}/pull/${number}`,
          state: "OPEN",
          reviewDecision: "",
          reviews: [],
          checks: [{ name: "tests", status: "COMPLETED", conclusion: "SUCCESS" }],
        };
        pulls.push(found);
      } else {
        found = pulls.find(
          (p) =>
            p.repo === url.searchParams.get("repo") &&
            (String(p.number) === url.searchParams.get("number") ||
              p.head === url.searchParams.get("head")),
        );
      }
      res.writeHead(found ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify(found ? view(found) : {}));
    });
  });
  await new Promise((done) => server.listen(port, "127.0.0.1", done));
  return {
    pulls,
    review(number, login, state) {
      const pull = pulls.find((p) => p.number === number);
      pull.reviews.push({ author: { login }, state, submittedAt: new Date().toISOString() });
      pull.reviewDecision = state;
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
