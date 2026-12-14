import { onBeforeUnmount, onMounted, type Ref } from "vue";

/**
 * Fades `.reveal` elements in as they scroll into view. The hidden state in
 * style.css is gated on `html.js`, so with JavaScript off everything stays
 * visible; with IntersectionObserver missing we reveal at once.
 */
export function useReveal(root: Ref<HTMLElement | null>): void {
  let io: IntersectionObserver | undefined;

  onMounted(() => {
    const els = root.value?.querySelectorAll<HTMLElement>(".reveal") ?? [];
    if (typeof IntersectionObserver === "undefined") {
      for (const el of els) el.classList.add("in");
      return;
    }
    io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add("in");
          io?.unobserve(entry.target);
        }
      },
      { threshold: 0.12 },
    );
    for (const el of els) io.observe(el);
  });

  onBeforeUnmount(() => io?.disconnect());
}
