import { ApiFailure } from "./errors.mjs";
export async function readJson(request, { limit = 8192, timeout = 5000 } = {}) {
  if (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  )
    throw new ApiFailure("invalid_content_type", 415);
  const advertised = Number(request.headers.get("content-length") || 0);
  if (!Number.isInteger(advertised) || advertised < 0)
    throw new ApiFailure("invalid_request", 400);
  if (advertised > limit) throw new ApiFailure("payload_too_large", 413);
  const reader = request.body?.getReader();
  if (!reader) throw new ApiFailure("invalid_request", 400);
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new ApiFailure("request_timeout", 408)),
      timeout,
    );
  });
  try {
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await Promise.race([reader.read(), deadline]);
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new ApiFailure("payload_too_large", 413);
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    void reader.cancel().catch(() => {});
    if (error instanceof ApiFailure) throw error;
    throw new ApiFailure("invalid_request", 400);
  } finally {
    clearTimeout(timer);
  }
}
