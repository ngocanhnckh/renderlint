// A library that indexes customers synchronously when the page loads: ~800ms on the main thread,
// nearly all of it inside builtins (JSON.parse, Array#sort). Blaming the leaf sample would name
// the builtin, or nothing; renderlint should name the caller doing the work (indexCustomers).
function indexCustomers() {
  let acc = 0;
  const t0 = performance.now();
  while (performance.now() - t0 < 800) {
    const rows = JSON.parse('[{"n":"Ada","t":31},{"n":"Grace","t":85},{"n":"Linus","t":55},{"n":"Margaret","t":78}]');
    rows.sort((a, b) => a.t - b.t);
    acc += rows.length;
  }
  return acc;
}
window.addEventListener('load', function onIndex() { window.customerIndex = indexCustomers(); });
