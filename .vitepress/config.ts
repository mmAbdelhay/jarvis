import { defineConfig } from "vitepress";

const SOCIAL_TITLE = "Jarvis: your coding agents, your team, one app";
const SOCIAL_DESCRIPTION =
  "Jarvis runs your Claude Code and Codex agents in real terminals and connects you with the developers on your project: chat, calls, rooms and shared todos.";
const OG_IMAGE = "https://mmabdelhay.github.io/jarvis/media/site/og.png";

// The docs site, built from the markdown that already lives in this
// repository rather than from a copy of it.
//
// `srcDir` is the repository root, which is the whole trick: every relative
// link in README.md, SETUP.md and docs/** resolves here exactly as it does on
// GitHub, so the 65 cross-links between them keep working in both places and
// there is no second copy of anything to drift. The cost is `srcExclude`,
// which has to name everything that is code rather than prose.
export default defineConfig({
  title: "Jarvis",
  description: SOCIAL_DESCRIPTION,
  lang: "en-GB",

  // Project pages live under the repository name, not at the domain root.
  base: "/jarvis/",

  srcDir: ".",
  outDir: ".vitepress/dist",
  cacheDir: ".vitepress/cache",

  // The front page is index.md, which renders the custom landing theme.
  // README.md is written for GitHub first and is still built, as /README.
  appearance: "dark",

  head: [
    ["link", { rel: "icon", type: "image/svg+xml", href: "/jarvis/icon.svg" }],
    ["meta", { name: "theme-color", content: "#070a14" }],
    ["meta", { property: "og:type", content: "website" }],
    ["meta", { property: "og:title", content: SOCIAL_TITLE }],
    ["meta", { property: "og:description", content: SOCIAL_DESCRIPTION }],
    ["meta", { property: "og:image", content: OG_IMAGE }],
    ["meta", { name: "twitter:card", content: "summary_large_image" }],
    ["meta", { name: "twitter:title", content: SOCIAL_TITLE }],
    ["meta", { name: "twitter:description", content: SOCIAL_DESCRIPTION }],
    ["meta", { name: "twitter:image", content: OG_IMAGE }],
  ],

  srcExclude: [
    // Never published. .gitignore keeps these out of the repository; this
    // keeps them out of the site, which is a second thing to remember — so
    // scripts/check-docs-pages.mjs checks every built page is git-tracked
    // rather than trusting this list to stay complete.
    "docs/superpowers/**",
    "apps/**",
    "packages/**",
    "spikes/**",
    "design/**",
    "config/**",
    "scripts/**",
    ".github/**",
    ".claude/**",
    ".agents/**",
    "**/node_modules/**",
    ".vitepress/dist/**",
  ],

  cleanUrls: true,
  lastUpdated: true,

  // A link that 404s on the site is usually a link that 404s on GitHub too, so
  // the build fails rather than ship one. The exceptions are links to files
  // that resolve perfectly well in the repository but are not pages here:
  // LICENSE and NOTICE carry no .md extension, and spikes/ is excluded above.
  ignoreDeadLinks: [/^\.\/LICENSE$/, /^\.\/NOTICE$/, /spikes\//],

  themeConfig: {
    nav: [
      { text: "Start here", link: "/docs/start/what-is-jarvis" },
      { text: "Guide", link: "/docs/guide/dashboard" },
      { text: "How it works", link: "/docs/how-it-works/overview" },
      { text: "Develop", link: "/docs/develop/architecture" },
      { text: "Changelog", link: "/CHANGELOG" },
      {
        text: "Download",
        link: "https://github.com/mmAbdelhay/jarvis/releases/latest",
      },
    ],

    sidebar: [
      {
        text: "Start here",
        items: [
          { text: "What is Jarvis", link: "/docs/start/what-is-jarvis" },
          { text: "Install", link: "/docs/start/install" },
          { text: "Your first 30 minutes", link: "/docs/start/first-30-minutes" },
          { text: "FAQ", link: "/docs/start/faq" },
        ],
      },
      {
        text: "Your agents",
        items: [
          { text: "Dashboard", link: "/docs/guide/dashboard" },
          { text: "Agents and sessions", link: "/docs/guide/agents-and-sessions" },
          { text: "Voice", link: "/docs/guide/voice" },
          { text: "Terminal", link: "/docs/guide/terminal" },
          { text: "Changes", link: "/docs/guide/changes" },
          { text: "Reviews", link: "/docs/guide/reviews" },
          { text: "Tracker", link: "/docs/guide/tracker" },
          { text: "Todos", link: "/docs/guide/todos" },
        ],
      },
      {
        text: "The Workspace",
        items: [
          { text: "Workspace tabs", link: "/docs/guide/workspace-tabs" },
          { text: "The API client", link: "/docs/guide/api-client" },
          { text: "The routes", link: "/docs/guide/routes" },
        ],
      },
      {
        text: "People",
        items: [
          { text: "Collaboration overview", link: "/docs/guide/collaboration" },
          { text: "People and chat", link: "/docs/guide/people-and-chat" },
          { text: "Calls", link: "/docs/guide/calls" },
          { text: "Rooms", link: "/docs/guide/rooms" },
          { text: "Shared todos and PR threads", link: "/docs/guide/shared-todos-and-pr-threads" },
        ],
      },
      {
        text: "Phone and remote",
        items: [
          { text: "Phone app", link: "/docs/guide/phone-app" },
          { text: "iPhone and iPad", link: "/docs/guide/ios-install" },
          { text: "Remote access", link: "/docs/guide/remote-access" },
          { text: "Phone notifications", link: "/docs/guide/phone-notifications" },
        ],
      },
      {
        text: "Running Jarvis",
        items: [
          { text: "Setup on a new machine", link: "/SETUP" },
          { text: "Installation details", link: "/docs/guide/installation" },
          { text: "Configuration", link: "/docs/guide/configuration" },
          { text: "Tray icon", link: "/docs/guide/tray" },
          { text: "Background daemon", link: "/docs/guide/background-daemon" },
          { text: "Updates", link: "/docs/guide/updates" },
          { text: "Troubleshooting", link: "/docs/guide/troubleshooting" },
        ],
      },
      {
        text: "How it works",
        collapsed: false,
        items: [
          { text: "Overview", link: "/docs/how-it-works/overview" },
          { text: "Core and hosts", link: "/docs/how-it-works/core-and-hosts" },
          { text: "Identity and trust", link: "/docs/how-it-works/identity-and-trust" },
          { text: "Networking", link: "/docs/how-it-works/networking" },
          { text: "Chat delivery", link: "/docs/how-it-works/chat-delivery" },
          { text: "Shared-todo sync", link: "/docs/how-it-works/shared-todo-sync" },
          { text: "Rooms", link: "/docs/how-it-works/rooms" },
          { text: "Remote bridge", link: "/docs/how-it-works/remote-bridge" },
          { text: "Where data lives", link: "/docs/how-it-works/where-data-lives" },
          { text: "Security model", link: "/docs/how-it-works/security-model" },
        ],
      },
      {
        text: "Working on it",
        collapsed: true,
        items: [
          { text: "Architecture", link: "/docs/develop/architecture" },
          { text: "Conventions", link: "/docs/develop/conventions" },
          { text: "Testing", link: "/docs/develop/testing" },
          { text: "The sim peer", link: "/docs/develop/sim-peer" },
          { text: "The phone's working day", link: "/docs/develop/phone-day" },
          { text: "Adding a Workspace tab", link: "/docs/develop/adding-a-tab" },
          { text: "Contributing", link: "/CONTRIBUTING" },
        ],
      },
      {
        text: "The project",
        items: [
          { text: "Changelog", link: "/CHANGELOG" },
          { text: "Security", link: "/SECURITY" },
        ],
      },
    ],

    socialLinks: [{ icon: "github", link: "https://github.com/mmAbdelhay/jarvis" }],

    search: { provider: "local" },

    editLink: {
      pattern: "https://github.com/mmAbdelhay/jarvis/edit/master/:path",
      text: "Edit this page on GitHub",
    },

    footer: {
      message:
        'MIT licensed. Third-party components keep their own licences — see <a href="https://github.com/mmAbdelhay/jarvis/blob/master/NOTICE">NOTICE</a>.',
      copyright: "© 2026 Muhammad AbdElHay",
    },
  },
});
