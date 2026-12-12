import assert from 'node:assert/strict';
import fs from 'node:fs';
const config=JSON.parse(fs.readFileSync(new URL('../wrangler.json',import.meta.url)));
assert.equal(config.name,'bookwell-api');
assert.equal(config.account_id,'0a5d47483e3cd5cbe0cd31f6b93fbd48');
assert.deepEqual(config.routes,[{pattern:'api.booking.aladdinpop.com',custom_domain:true}]);
assert.equal(config.vars.ACCOUNT_API_ENABLED,'false','Account activation needs its own migration/acceptance change');
assert.equal(config.workers_dev,false);assert.equal(config.preview_urls,false);
assert.equal(config.d1_databases.length,1);assert.equal(config.d1_databases[0].database_id,'d4aea47c-0bf6-4a25-b2d1-7b851e63044c');
assert.equal(config.observability.enabled,false);
console.log('Verified isolated backend account, domain, database and launch gates.');

assert.ok(config.secrets?.required?.includes("INVITATION_LINK_KEY"), "Invitation key must be a declared server secret");
