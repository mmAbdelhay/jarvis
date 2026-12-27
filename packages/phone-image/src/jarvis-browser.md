# The browser on this phone

The person signs in to sites by hand in the Jarvis app (a project's Browser). Each project has its
own saved browser profile. To use that signed-in profile from a script:

    jarvis-browser run script.js            # the project is the folder you are in
    jarvis-browser run --project shop script.js

The command closes the app's browser, lends the profile to the script, and gives it back when the
script ends. In the script:

```js
const { chromium } = require("playwright-core");

(async () => {
  const context = await chromium.launchPersistentContext(
    process.env.JARVIS_BROWSER_PROFILE,
    JSON.parse(process.env.JARVIS_BROWSER_OPTIONS),
  );
  const page = await context.newPage();
  await page.goto("https://uat.example.com/");
  await page.pdf({ path: "guide.pdf", format: "A4" });
  await context.close(); // always: this is what saves a refreshed sign-in
})();
```

Rules:

- Always pass both values as given, and do not add a debugging port.
- Do not copy the profile folder, and do not print or save cookies or storage state.
- One script at a time. Close the context before the script ends.
- If the page asks to sign in again, ask the person to sign in from the app. Do not ask for their
  password.
- A sign-in kept only in the page's sessionStorage does not outlive its tab, so a script cannot
  reuse it.
