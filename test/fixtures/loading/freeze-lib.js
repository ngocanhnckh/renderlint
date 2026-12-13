// A "search index" library that builds its index synchronously when the page loads: it blocks the
// main thread for ~800ms. renderlint should name this file and the function (buildSearchIndex).
function buildSearchIndex() {
  const start = performance.now();
  const index = {};
  while (performance.now() - start < 800) { const w = Math.random().toString(36).slice(2, 7); index[w] = (index[w] || 0) + 1; }
  return index;
}
window.addEventListener('load', function onLoad() { window.searchIndex = buildSearchIndex(); });
