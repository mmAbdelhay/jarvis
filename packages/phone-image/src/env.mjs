// The environment everything in the phone's Linux runs with. The Android side starts programs with
// `env -i` and only HOME, PATH, LANG, TERM and TMPDIR, so the rest is decided here. /root survives
// an image update and nothing else under / does, so every "install for me" folder points into it.
export function phoneEnv(base) {
  const home = base.HOME || "/root";
  const path = (base.PATH || "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin")
    .split(":")
    .filter(Boolean);
  const own = [`${home}/.npm-global/bin`, `${home}/go/bin`, `${home}/.config/composer/vendor/bin`];
  return {
    ...base,
    HOME: home,
    PATH: [...own.filter((dir) => !path.includes(dir)), ...path].join(":"),
    LANG: base.LANG || "C.UTF-8",
    // jarvisd offers the phone-only channels (project copy, browser) only where this is set.
    JARVIS_PHONE: "1",
    // Jarvis opens terminals with $SHELL, which `env -i` leaves unset.
    SHELL: base.SHELL || "/bin/bash",
    // The image is replaced as a whole; a self-update would be lost and could break it.
    DISABLE_AUTOUPDATER: "1",
    // Sign-in links go to the app (handoff.mjs).
    BROWSER: "xdg-open",
    NPM_CONFIG_PREFIX: `${home}/.npm-global`,
    // Android refuses hard links, which pnpm would otherwise make out of its store. This is for
    // pnpm 11; pnpm 10 reads its rc file (ensurePnpmCopy), as an npm_config_ name makes npm warn.
    pnpm_config_package_import_method: "copy",
    // So `require("playwright-core")` works from any script, without an install per project.
    NODE_PATH: base.NODE_PATH || "/usr/local/lib/node_modules",
  };
}

/**
 * The same for pnpm 10, in its own rc under /root, which outlives image updates and is seeded only
 * once. A value the user set stays. Returns the text to write, or undefined.
 */
export function ensurePnpmCopy(text = "") {
  if (/^\s*package-import-method\s*=/m.test(text)) return undefined;
  const gap = text && !text.endsWith("\n") ? "\n" : "";
  return `${text}${gap}package-import-method=copy\n`;
}
