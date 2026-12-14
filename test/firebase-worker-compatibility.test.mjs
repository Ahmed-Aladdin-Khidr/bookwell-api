import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
test('Workers supports fail-closed Firebase fetch redirects',()=>{
 const config=JSON.parse(fs.readFileSync(new URL('../wrangler.json',import.meta.url)));
 assert.ok(config.compatibility_flags.includes('fetch_redirect_error'));
 const source=fs.readFileSync(new URL('../src/features/auth/firebase-liveness.mjs',import.meta.url),'utf8');
 assert.match(source,/redirect:\s*"error"/);
});
