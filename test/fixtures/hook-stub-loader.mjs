// ESM resolve/load hooks for the hook tests: src/index.js and the imports of the hook's
// incremental re-check (src/config.js, src/routes/incremental.js) resolve to hook-stub.mjs.
const STUB = new URL('./hook-stub.mjs', import.meta.url).href;

export async function resolve(specifier, context, next) {
  const parent = context.parentURL || '';
  if (specifier === './index.js' && parent.endsWith('/src/hook.js')) return { url: STUB, shortCircuit: true };
  if ((specifier === './config.js' || specifier === './routes/incremental.js') && parent.endsWith('/src/hook.js')) return { url: STUB, shortCircuit: true };
  return next(specifier, context);
}
