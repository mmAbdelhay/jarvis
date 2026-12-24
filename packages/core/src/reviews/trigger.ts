import { REVIEW_MARKER, TRUSTED_ASSOCIATIONS } from "./types.js";
import type { ReviewComment, ReviewsConfig } from "./types.js";

/** `skip`: never pasted or shown as pending. `hold`: from outside the team, kept in
 *  history until the user approves it with Send to session. `queue`: paste it. */
export function triggerDecision(
  c: ReviewComment,
  login: string,
  cfg: ReviewsConfig,
): "queue" | "hold" | "skip" {
  const author = c.author.toLowerCase();
  if (author === login.toLowerCase()) return "skip";
  if (c.body.includes(REVIEW_MARKER)) return "skip";
  if (cfg.ignoreBots && c.isBot) return "skip";
  if (cfg.authors.length > 0 && !cfg.authors.some((name) => name.toLowerCase() === author)) {
    return "skip";
  }
  if (!c.body.toLowerCase().includes(cfg.requireText.trim().toLowerCase())) return "skip";
  if (cfg.trust === "collaborators" && !TRUSTED_ASSOCIATIONS.has(c.association ?? "NONE")) {
    return "hold";
  }
  return "queue";
}
