import { rename, unlink, writeFile } from "node:fs/promises";

// A reader never sees a half-written file: the contents land beside the target and are renamed over it.
export async function writeFileAtomically(path, contents) {
  const temporaryPath = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(temporaryPath, contents, "utf8");
    await rename(temporaryPath, path);
  } catch (error) {
    await unlink(temporaryPath).catch(() => {});
    throw error;
  }
}
