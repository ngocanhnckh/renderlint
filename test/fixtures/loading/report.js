// "Generate report" on actions.html: ~700ms of synchronous work on the click, so the page can't
// respond or repaint meanwhile. The click handler lives here (not inline) so renderlint names
// this file, not actions.html.
function generateReport() {
  const t = performance.now();
  while (performance.now() - t < 700);
}
document.getElementById('report').onclick = () => { generateReport(); document.getElementById('report').textContent = 'Report ready'; };
