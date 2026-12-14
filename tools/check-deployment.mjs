import assert from "node:assert/strict";
import fs from "node:fs";
const config = JSON.parse(
  fs.readFileSync(new URL("../wrangler.json", import.meta.url)),
);
assert.equal(config.name, "bookwell-api");
assert.equal(config.account_id, "0a5d47483e3cd5cbe0cd31f6b93fbd48");
assert.deepEqual(config.routes, [
  { pattern: "api.booking.aladdinpop.com", custom_domain: true },
  { pattern: "api.bookwell.aladdinpop.com", custom_domain: true },
]);
assert.equal(
  config.vars.ACCOUNT_API_ENABLED,
  "true",
  "Core accounts use the reviewed fresh-identity cutover",
);
assert.equal(config.workers_dev, false);
assert.equal(config.preview_urls, false);
assert.equal(config.d1_databases.length, 1);
assert.equal(
  config.d1_databases[0].database_id,
  "d4aea47c-0bf6-4a25-b2d1-7b851e63044c",
);
assert.equal(config.observability.enabled, false);
console.log(
  "Verified isolated backend account, domain, database and launch gates.",
);

assert.ok(
  config.secrets?.required?.includes("INVITATION_LINK_KEY"),
  "Invitation key must be a declared server secret",
);

for (const [name, namespace, limit] of [
  ["PRIVATE_REQUEST_RATE_LIMITER", "6012122", 120],
  ["ACCOUNT_WRITE_RATE_LIMITER", "6012123", 30],
]) {
  const binding = config.ratelimits.find((item) => item.name === name);
  assert.ok(binding);
  assert.equal(binding.namespace_id, namespace);
  assert.deepEqual(binding.simple, { limit, period: 60 });
}
assert.equal(
  new Set(config.ratelimits.map((item) => item.namespace_id)).size,
  config.ratelimits.length,
);

assert.equal(
  config.vars.PLATFORM_ADMIN_ENABLED,
  "true",
  "Platform access remains limited to the verified encrypted personal allowlist",
);

assert.deepEqual(
  config.triggers.crons,
  ["* * * * *", "17 3 * * *"],
  "Video expiry needs minute cleanup; analytics retention stays daily",
);

assert.equal(
  config.vars.CALENDLY_CONNECTION_ENABLED,
  "false",
  "Calendly activation requires its separate provider/browser/client acceptance",
);

assert.equal(config.vars.PUSH_ENABLED,'true','Supported push uses the reviewed provider evidence and runtime deferral');
assert.ok(config.compatibility_flags.includes('nodejs_compat'),'Push signing requires actual Node-compatible Worker crypto');
assert.ok(config.compatibility_flags.includes('fetch_redirect_error'),'Provider requests must reject redirects');

const cutover = JSON.parse(fs.readFileSync(new URL('../release/account-cutover.json', import.meta.url)));
assert.equal(cutover.format, 1);
assert.equal(cutover.legacyProfileDecision, 'preserve-private-start-fresh');
assert.equal(cutover.identityImportPerformed, false);
assert.equal(cutover.pauseResumeVerified, true);
assert.equal(cutover.legacyClinicGateFrozen, true);
assert.match(cutover.finalArchiveSha256, /^[a-f0-9]{64}$/);
assert.equal(cutover.destinationAccountsBeforeActivation, 0);
assert.equal(cutover.destinationClinicalRowsBeforeActivation, 0);
assert.equal(cutover.migrationCount, 19);

const admin = JSON.parse(fs.readFileSync(new URL('../release/platform-admin-acceptance.json', import.meta.url)));
assert.equal(admin.encryptedPersonalAllowlistVerified, true);
assert.equal(admin.nonAdminDeniedLocally, true);
assert.equal(admin.pauseResumeAuditVerifiedLocally, true);
assert.equal(admin.productionAcceptanceRequired, true);
