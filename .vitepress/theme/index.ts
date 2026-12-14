import DefaultTheme from "vitepress/theme";
import type { Theme } from "vitepress";
import Landing from "./components/Landing.vue";
import "./style.css";
import "./landing.css";

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component("Landing", Landing);
    // Gate for `.reveal`: content is only hidden once JS is known to be
    // running, so a no-JS visitor still sees the whole page.
    if (typeof document !== "undefined") document.documentElement.classList.add("js");
  },
} satisfies Theme;
