// Takes the visitor to a section of the current page: scrolls it into view (instantly for
// reduced-motion users) and moves focus to its heading (`<id>-heading`, focusable with
// tabIndex -1), so keyboard and screen-reader users land there too.
export function scrollToSection(id) {
  const section = document.getElementById(id);
  if (!section) return;
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  section.scrollIntoView?.({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  document.getElementById(`${id}-heading`)?.focus({ preventScroll: true });
}
