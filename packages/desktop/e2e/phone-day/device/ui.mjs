// Reads a `uiautomator dump` and judges a screen by what a thumb and a screen reader get.
const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (text) =>
  text.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (all, name) => {
    if (name[0] !== "#") return entities[name] ?? all;
    return String.fromCodePoint(
      name[1] === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1)),
    );
  });

/** The dump's nodes in document order, each with its parent and children. */
export function parse(xml) {
  const nodes = [];
  const stack = [];
  for (const [tag, closing, attributes = "", selfClosing] of xml.matchAll(
    /<(\/?)node\b((?:[^>"]|"[^"]*")*?)(\/?)>/g,
  )) {
    if (closing) {
      stack.pop();
      continue;
    }
    const get = (name) =>
      decode(new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes)?.[1] ?? "");
    const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = (get("bounds").match(/-?\d+/g) ?? []).map(Number);
    const node = {
      text: get("text"),
      desc: get("content-desc"),
      cls: get("class"),
      clickable: get("clickable") === "true",
      enabled: get("enabled") !== "false",
      scrollable: get("scrollable") === "true",
      bounds: { x1, y1, x2, y2 },
      parent: stack.at(-1),
      children: [],
    };
    node.parent?.children.push(node);
    nodes.push(node);
    if (!selfClosing && !tag.endsWith("/>")) stack.push(node);
  }
  return nodes;
}

const subtree = (node) => [node, ...node.children.flatMap(subtree)];

/** What a screen reader would say for a node: its own words, else those inside it. */
export function labelOf(node) {
  if (node.desc) return node.desc;
  if (node.text) return node.text;
  return subtree(node)
    .slice(1)
    .map((n) => n.desc || n.text)
    .filter(Boolean)
    .join(" ");
}

export const center = ({ bounds: b }) => [
  Math.round((b.x1 + b.x2) / 2),
  Math.round((b.y1 + b.y2) / 2),
];

/** The first enabled node named `pattern`, a pressable one before plain text. */
export function find(nodes, pattern) {
  const matches = (value) => (pattern instanceof RegExp ? pattern.test(value) : value === pattern);
  const named = nodes.filter(
    (n) => n.enabled && matches(n.clickable ? labelOf(n) : n.desc || n.text),
  );
  return named.find((n) => n.clickable) ?? named[0];
}

/**
 * Problems a person would meet on this screen. `screen` is { width, height, density } in
 * pixels and dpi. "text-maybe-cut" is an estimate (the dump has no truncation flag): look at
 * the screenshot.
 */
export function screenFlags(nodes, screen) {
  const dp = (px) => (px * 160) / screen.density;
  const flags = [];
  const add = (kind, node, what) => {
    const [x, y] = center(node);
    flags.push({ kind, what: what.slice(0, 60), at: `${x},${y}` });
  };
  for (const node of nodes) {
    const { x1, y1, x2, y2 } = node.bounds;
    const width = x2 - x1;
    const height = y2 - y1;
    if (width <= 0 || height <= 0) continue;
    const name = labelOf(node);
    const container = node.scrollable || /WebView|ScrollView|RecyclerView/.test(node.cls);
    if (node.clickable && !container) {
      if (!name.trim()) add("missing-label", node, node.cls);
      // A row half scrolled away is not a small target.
      const clipped = y1 <= 0 || y2 >= screen.height || scrollClipped(node);
      if (!clipped && (dp(width) < 44 || dp(height) < 44)) {
        add(
          "small-target",
          node,
          `${name || node.cls} ${Math.round(dp(width))}x${Math.round(dp(height))}dp`,
        );
      }
    }
    if (node.text) {
      // About 6dp a character at the smallest size the app uses.
      const crowded =
        !node.text.includes("\n") && dp(height) < 30 && node.text.length * 6 > dp(width) * 1.15;
      if (crowded || x2 > screen.width) add("text-maybe-cut", node, node.text);
    }
    if (/ProgressBar/.test(node.cls)) {
      const around = node.parent ? subtree(node.parent) : [node];
      if (!around.some((n) => (n.text || n.desc).trim()))
        add("spinner-without-words", node, node.cls);
    }
  }
  return flags;
}

function scrollClipped(node) {
  for (let up = node.parent; up; up = up.parent) {
    if (up.scrollable) return node.bounds.y1 <= up.bounds.y1 || node.bounds.y2 >= up.bounds.y2;
  }
  return false;
}
