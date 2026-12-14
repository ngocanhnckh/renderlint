// Stubbed renderlint modules for the hook tests. When RENDERLINT_HOOK_STUB is set, check()
// returns the JSON value of that env var (or throws { throw: "msg" }), and formatPretty is fixed.
const stub = () => JSON.parse(process.env.RENDERLINT_HOOK_STUB || '{}');

export async function check() {
  const s = stub();
  if (s && s.throw) throw new Error(s.throw);
  return s;
}

export function formatPretty() {
  return 'STUB-PRETTY';
}

export async function loadConfig() {
  return { config: {}, file: null };
}

export function readPageMap() {
  return null; // no page map: the hook does a full run
}

export function planIncremental() {
  throw new Error('not used: no page map');
}

export function updatePageMap() {
  return [];
}
