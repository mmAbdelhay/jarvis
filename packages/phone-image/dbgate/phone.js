// DbGate on a phone screen, added to its page by the image (Dockerfile). First-time defaults only:
// a theme the user picks in DbGate still wins.
(() => {
  const NARROW = 700;

  // DbGate follows the system unless a theme was chosen. The app is dark.
  const real = window.matchMedia.bind(window);
  window.matchMedia = (query) => {
    const list = real(query);
    if (!/prefers-color-scheme:\s*dark/.test(query)) return list;
    return new Proxy(list, {
      get: (target, key) => {
        if (key === "matches") return true;
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };

  // A table's column and filter list would cover its rows. Its own button still opens it.
  if (window.innerWidth < NARROW && localStorage.getItem("dataGrid_collapsedLeftColumn") === null) {
    localStorage.setItem("dataGrid_collapsedLeftColumn", "true");
  }

  const style = document.createElement("style");
  // DbGate hides itself under 600px with a "not supported on mobile" notice, and offers no setting
  // for it or for its Upgrade buttons.
  style.textContent = `
    .dbgate-screen { display: block !important; }
    .not-supported { display: none !important; }
    .upgrade-button, [data-testid="TabsPanel_buttonUpgrade"] { display: none !important; }
  `;
  document.head.append(style);

  // The side panel covers most of a phone, so it closes once a table has been chosen.
  document.addEventListener(
    "click",
    (event) => {
      if (window.innerWidth >= NARROW) return;
      // Not the chevron, which only opens the row's columns.
      if (event.target.closest?.(".expand-icon")) return;
      if (!event.target.closest?.('[data-testid^="app-object-group-items-"] .main')) return;
      setTimeout(() => document.querySelector('[data-testid="WidgetIconPanel_database"]')?.click());
    },
    true,
  );
})();
