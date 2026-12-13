// "Generate report" on actions.html: ~700ms of synchronous work on the click, so the page can't
// respond or repaint meanwhile. renderlint should name this file and the function (generateReport).
function generateReport() {
  const t = performance.now();
  while (performance.now() - t < 700);
}
