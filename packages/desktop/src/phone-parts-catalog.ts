// What a program, a Python module or a project file means for the phone. A name that is not here is
// no guess: it stays out of the list (the account's own CLI may still suggest it).
import type { OwnPackage, PackageSource, PhonePack } from "@jarvis/wire";

export type Meaning =
  | { kind: "ready"; pack: PhonePack }
  | { kind: "own"; package: OwnPackage }
  | { kind: "replaced" }
  | { kind: "impossible"; why: "mac" | "production" };

const ready = (pack: PhonePack): Meaning => ({ kind: "ready", pack });
const own = (from: PackageSource, name: string): Meaning => ({
  kind: "own",
  package: { from, name },
});
const mac: Meaning = { kind: "impossible", why: "mac" };
const production: Meaning = { kind: "impossible", why: "production" };
const replaced: Meaning = { kind: "replaced" };

const table = (rows: [string, Meaning][]): ReadonlyMap<string, Meaning> =>
  new Map(rows.flatMap(([names, meaning]) => names.split(" ").map((name) => [name, meaning])));

/** Programs, by the name they are run with. What the base image has is left out. */
export const PROGRAMS = table([
  [
    "php composer artisan phpunit pest mysql mysqldump redis-cli redis-server meilisearch",
    ready("php"),
  ],
  ["go gofmt golangci-lint mariadb mariadb-dump", ready("go")],
  ["chromium google-chrome playwright puppeteer cypress ffmpeg ffprobe", ready("browser")],
  ["code-server", ready("editor")],
  ["copilot", ready("copilot")],
  ["codex", ready("codex")],
  ["docker docker-compose podman colima", replaced],
  ["jq", own("apt", "jq")],
  ["pandoc", own("apt", "pandoc")],
  ["convert magick identify mogrify", own("apt", "imagemagick")],
  ["pdftotext pdftoppm pdfinfo pdfimages", own("apt", "poppler-utils")],
  ["qpdf", own("apt", "qpdf")],
  ["tesseract", own("apt", "tesseract-ocr")],
  ["soffice libreoffice", own("apt", "libreoffice-nogui")],
  ["protoc", own("apt", "protobuf-compiler")],
  ["psql pg_dump", own("apt", "postgresql-client")],
  ["sqlite3", own("apt", "sqlite3")],
  ["make", own("apt", "make")],
  ["shellcheck", own("apt", "shellcheck")],
  ["tree", own("apt", "tree")],
  ["fd fdfind", own("apt", "fd-find")],
  ["dot", own("apt", "graphviz")],
  ["ruby gem bundle", own("apt", "ruby")],
  ["java javac", own("apt", "default-jdk-headless")],
  ["tsx", own("npm", "tsx")],
  ["mmdc", own("npm", "@mermaid-js/mermaid-cli")],
  ["prettier", own("npm", "prettier")],
  ["osascript xcodebuild xcrun swift brew pbcopy pbpaste open afplay say defaults sips", mac],
  ["kubectl helm terraform aws gcloud az", production],
]);

/** Python modules, by the name they are imported with. */
export const MODULES = table([
  ["openpyxl", own("pypi", "openpyxl")],
  ["docx", own("pypi", "python-docx")],
  ["pptx", own("pypi", "python-pptx")],
  ["PIL", own("pypi", "pillow")],
  ["pypdf", own("pypi", "pypdf")],
  ["pdfplumber", own("pypi", "pdfplumber")],
  ["reportlab", own("pypi", "reportlab")],
  ["requests", own("pypi", "requests")],
  ["httpx", own("pypi", "httpx")],
  ["yaml", own("pypi", "PyYAML")],
  ["bs4", own("pypi", "beautifulsoup4")],
  ["lxml", own("pypi", "lxml")],
  ["pandas", own("pypi", "pandas")],
  ["numpy", own("pypi", "numpy")],
  ["matplotlib", own("pypi", "matplotlib")],
  ["playwright", ready("browser")],
]);

/** Files at the top of a project, and what they say about it. */
export const PROJECT_FILES = table([
  ["composer.json artisan", ready("php")],
  ["go.mod", ready("go")],
  [
    "playwright.config.ts playwright.config.js cypress.config.ts cypress.config.js",
    ready("browser"),
  ],
  ["docker-compose.yml docker-compose.yaml compose.yml compose.yaml Dockerfile", replaced],
  ["Makefile", own("apt", "make")],
  ["Gemfile", own("apt", "ruby")],
  ["pom.xml build.gradle", own("apt", "default-jdk-headless")],
]);
