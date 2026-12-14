// Test entry: registers the stubbing loader, then runs the real CLI (bin/renderlint.js).
import { register } from 'node:module';
register('./hook-stub-loader.mjs', import.meta.url);
await import('../../bin/renderlint.js');
