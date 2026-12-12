import test from "node:test";
import assert from "node:assert/strict";
import { readJson } from "../src/json-body.mjs";
const request = (body, headers = {}) =>
  new Request("https://api.example.invalid/v1/me", {
    method: "PATCH",
    body,
    headers: { "content-type": "application/json", ...headers },
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  });
test("mutation intake rejects wrong media, invalid JSON and oversized streamed bodies", async () => {
  for (const [body, headers, status] of [
    ["{}", { "content-type": "application/jsonp" }, 415],
    ["{", {}, 400],
    ["x".repeat(8193), {}, 413],
  ])
    await assert.rejects(
      () => readJson(request(body, headers)),
      (e) => e.status === status,
    );
  assert.deepEqual(
    await readJson(
      request('{"name":"مستخدم"}', {
        "content-type": "application/json; charset=utf-8",
      }),
    ),
    { name: "مستخدم" },
  );
});
test("slow body is bounded by a deadline without exposing payload values", async () => {
  const body = new ReadableStream({
    pull: () => new Promise(() => {}),
    cancel: () => {},
  });
  await assert.rejects(
    () => readJson(request(body), { timeout: 10 }),
    (e) => e.status === 408 && e.code === "request_timeout",
  );
});
