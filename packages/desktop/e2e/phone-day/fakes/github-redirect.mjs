// Loaded into a core with NODE_OPTIONS: its requests to GitHub's API go to the fake one.
const real = globalThis.fetch;
const to = process.env.DAY_TRACKER_API;
if (to) {
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : (input.url ?? String(input));
    if (!url.startsWith("https://api.github.com")) return real(input, init);
    const response = await real(url.replace("https://api.github.com", to), init);
    // Jarvis refuses an answer from outside the API, so it is shown the address it asked for.
    Object.defineProperty(response, "url", { value: url });
    return response;
  };
}
