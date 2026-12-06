import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const dataHome = mkdtempSync(join(tmpdir(), "bookorbit-models-"));
process.env.XDG_DATA_HOME = dataHome;
const { pipeline } = await import("../dist/pipeline.js");

function context(device) {
  return { job: { ctcServer: null, device, model: "mms", language: "nl", dtype: null, batchSize: null } };
}

test("an installed MMS package does not vouch for the other precision in the same folder", async (t) => {
  t.after(() => rmSync(dataHome, { recursive: true, force: true }));
  const dir = join(dataHome, "ghost-story", "models", "onnx-community", "mms-300m-1130-forced-aligner-ONNX");
  mkdirSync(join(dir, "onnx"), { recursive: true });
  writeFileSync(join(dir, "onnx", "model.onnx"), "complete");
  writeFileSync(join(dir, "onnx", "model_fp16.onnx"), "cut short");
  writeFileSync(join(dir, ".bookorbit-installed-mms-300m-1130-forced-aligner-ONNX"), "{}");

  assert.equal(await pipeline.modelInstalled(context("cpu")), true);
  assert.equal(await pipeline.modelInstalled(context("cuda")), false);
});
