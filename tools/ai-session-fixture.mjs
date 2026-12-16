// Local synthetic session-provider fixture. Not an HTTP route or production store.
import fs from "node:fs/promises";
import path from "node:path";
import validatePlan from "@aladdin/bookwell-contract/validators/ai-plan";
import validateRequest from "@aladdin/bookwell-contract/validators/ai-bridge-request";
import validateDisclosure from "@aladdin/bookwell-contract/validators/ai-provider-disclosure";
import {
  aiDigest,
  createAiPlanReviewer,
} from "../src/features/ai/plan-review.mjs";
const root = path.resolve(
  import.meta.dirname,
  "../../bookwell-ai-release/session-mvp",
);
async function save(name, value) {
  await fs.writeFile(
    path.join(root, name),
    JSON.stringify(value, null, 2) + "\n",
    { flag: "wx", mode: 0o600 },
  );
}
const mode = process.argv[2];
if (mode === "export") {
  await fs.mkdir(root, { mode: 0o700 });
  const context = {
    actorKey: "synthetic_patient_01", // gitleaks:allow -- public synthetic actor reference, not a credential.
    revision: 1,
    allowedTools: ["clarify", "find_clinics", "find_slots"],
    choices: [{ kind: "clinic", ref: "clinic_ref_01" }],
  };
  const disclosure = {
    id: "session_policy_20261216",
    providerName: "OpenAI · this Codex/ChatGPT session",
    modelName: "Current session; API model ID not selected",
    mode: "session_bridge",
    dataSummary:
      "Synthetic request, offered tool names and opaque sample references only. Manual session handoff, no API connection.",
    retentionSummary:
      "This session follows its account/workspace retention policy, which has not been verified. No zero-retention claim.",
    trainingSummary:
      "Account/workspace settings govern use; effective settings have not been verified. No API privacy promises apply here.",
    processingSummary:
      "Processed in this hosted OpenAI session, not a self-hosted runtime. Exact processing region not verified.",
    policyUrls: [
      "https://help.openai.com/en/articles/7730893-data-controls-in-chatgpt",
      "https://help.openai.com/en/articles/8983778-chat-and-file-retention-in-chatgpt",
    ],
    checkedAt: "2026-12-16",
  };
  const request = {
    version: 1,
    requestId: crypto.randomUUID(),
    contextDigest: await aiDigest(context),
    disclosureId: disclosure.id,
    disclosureDigest: await aiDigest(disclosure),
    language: "en",
    message:
      "Show available appointment times for the sample clinic I already selected. Do not make a booking.",
    allowedTools: context.allowedTools,
    choices: context.choices,
  };
  if (!validateRequest(request) || !validateDisclosure(disclosure))
    throw Error("Invalid fixture envelope");
  await save("request.json", request);
  await save("disclosure.json", disclosure);
  await save("trusted-fixture.json", {
    request,
    context,
    disclosure,
    ownerBinding: {
      actorKey: context.actorKey,
      expiresAt: Date.now() + 3600000,
    },
  });
  console.log(
    JSON.stringify({
      fixtureOnly: true,
      requestFile: path.join(root, "request.json"),
    }),
  );
} else if (mode === "review") {
  const f = JSON.parse(
    await fs.readFile(path.join(root, "trusted-fixture.json"), "utf8"),
  );
  const raw = await fs.readFile(
    path.join(root, "session-response.json"),
    "utf8",
  );
  if (Buffer.byteLength(raw) > 8192) throw Error("Response too large");
  const plan = JSON.parse(raw);
  const review = createAiPlanReviewer({
    validatePlan,
    validateRequest,
    validateDisclosure,
  });
  const result = await review({
    originalRequest: f.request,
    plan,
    disclosure: f.disclosure,
    currentContext: f.context,
    ownerBinding: f.ownerBinding,
  });
  await save("review-result.json", {
    result,
    fixtureOnly: true,
    domainDispatch: false,
    bookingEffects: 0,
    providerTransport: "manual current-session handoff",
  });
  console.log(JSON.stringify(result));
} else throw Error("Use export or review");
