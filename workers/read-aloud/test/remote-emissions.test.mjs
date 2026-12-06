import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { resolveRemoteCtcRun } from "@storyteller/ghost-story/emission-client";
import { createServer, diskFileStore, emissionService, listen, memoryJobs } from "@storyteller/ghost-story/http-server";

test("the emissions client can resolve a model on an authenticated Ghost Story server", { timeout: 10_000 }, async () => {
  const apiKey = randomUUID();
  const files = await diskFileStore();
  try {
    const emissions = emissionService({ jobs: memoryJobs(), files, device: "cpu" });
    const app = createServer({ services: [emissions], files, apiKey });
    const server = await listen(app, { host: "127.0.0.1", port: 0 });
    try {
      const url = `http://127.0.0.1:${server.address().port}`;
      const options = { model: "quartznet15x5", language: "en" };
      const run = await resolveRemoteCtcRun({ url, apiKey, timeout: 5000 }, options);
      assert.equal(run.variant, "quartznet15x5_en");
      assert.equal(run.device, "cpu");
      await assert.rejects(resolveRemoteCtcRun({ url, timeout: 5000 }, options), /needs an API key/);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await files[Symbol.asyncDispose]();
  }
});
