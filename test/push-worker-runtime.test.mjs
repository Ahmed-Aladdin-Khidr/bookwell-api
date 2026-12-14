import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { Miniflare } from "miniflare";

test("production Wrangler bundle encrypts and signs synthetic Web Push in workerd", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bookwell-push-runtime-"));
  let mf;
  const production=JSON.parse(await readFile("wrangler.json","utf8"));
  try {
    const config = join(dir, "wrangler.json");
    await writeFile(
      config,
      JSON.stringify({
        name: "push-runtime-probe",
        main: resolve("test/support/push-runtime-worker.mjs"),
        compatibility_date: "2026-12-12",
        compatibility_flags: production.compatibility_flags,
      }),
    );
    execFileSync(
      process.execPath,
      [
        "node_modules/wrangler/bin/wrangler.js",
        "deploy",
        "--dry-run",
        "--config",
        config,
        "--outdir",
        join(dir, "build"),
      ],
      {
        stdio: "pipe",
        env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
        timeout: 45000,
      },
    );
    const script = await readFile(
      join(dir, "build", "push-runtime-worker.js"),
      "utf8",
    );
    mf = new Miniflare({
      workers: [
        {
          config: {
            name: "push-runtime",
            compatibilityDate: "2026-12-12",
            compatibilityFlags: production.compatibility_flags,
            manifest: {
              mainModule: "index.mjs",
              modules: { "index.mjs": { type: "esm", contents: script } },
            },
          },
        },
      ],
    });
    const response = await mf.dispatchFetch("https://runtime.invalid/");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      runtime: "workerd",
      encrypted: true,
      accepted: true,
      privateStorage: true,
      androidReady: true,
      roundtrip: true,
    });
  } finally {
    await mf?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
