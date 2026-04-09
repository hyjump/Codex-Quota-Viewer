import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";

export async function withTempDir<T>(
  prefix: string,
  callback: (directoryPath: string) => Promise<T>,
) {
  const directoryPath = await mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await callback(directoryPath);
  } finally {
    await rm(directoryPath, { recursive: true, force: true });
  }
}
