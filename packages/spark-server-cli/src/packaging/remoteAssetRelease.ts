import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, copyFile, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME,
  SOURCE_SERVER_RELEASE_TARGETS,
  sourceServerReleaseDescriptorSchema,
  type SourceServerReleaseTarget,
} from "@spark/shared";

export { SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME };
export const SOURCE_SERVER_REMOTE_RELEASE_TARGETS = SOURCE_SERVER_RELEASE_TARGETS;

export async function beginSourceServerRemoteReleaseGeneration(options: {
  versionReleaseDir: string;
}): Promise<void> {
  await mkdir(options.versionReleaseDir, { recursive: true });
  // Bug cause: when a new-generation build failed before collect, the old descriptor still let dev connections consume the previous archive.
  // revoke the publish credential at generation start; re-publish the descriptor atomically only after all of this round's selected platforms complete.
  await rm(join(options.versionReleaseDir, SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME), {
    force: true,
  });
}

async function copyFileAtomic(source: string, destination: string): Promise<void> {
  const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await copyFile(source, temporary);
    // the descriptor is already void at generation start, so removing the same-named old archive first on Windows
    // exposes no half-generation; the complete temp file is then published with a single rename as before.
    await rm(destination, { force: true });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function collectSourceServerRemoteReleaseArchives(options: {
  distReleaseDir: string;
  versionReleaseDir: string;
  version: string;
  targets?: readonly SourceServerReleaseTarget[];
}): Promise<string[]> {
  await beginSourceServerRemoteReleaseGeneration({
    versionReleaseDir: options.versionReleaseDir,
  });
  const sources = (options.targets ?? SOURCE_SERVER_REMOTE_RELEASE_TARGETS).map((target) => ({
    target,
    fileName: `forge-server-${target}.tar.gz`,
    path: join(options.distReleaseDir, `forge-server-${target}.tar.gz`),
  }));
  for (const source of sources) {
    try {
      await access(source.path);
    } catch {
      throw new Error(
        `Missing Source Server remote release archive for ${source.target}: ${source.path}`,
      );
    }
  }
  const collected: string[] = [];
  const archives = [];
  for (const source of sources) {
    const destination = join(options.versionReleaseDir, source.fileName);
    await copyFileAtomic(source.path, destination);
    collected.push(destination);
    const [sha256, fileStat] = await Promise.all([sha256File(destination), stat(destination)]);
    archives.push({
      target: source.target,
      version: options.version,
      fileName: source.fileName,
      sha256,
      sizeBytes: fileStat.size,
      urls: [source.fileName],
    });
  }
  const descriptor = sourceServerReleaseDescriptorSchema.parse({
    schemaVersion: 1,
    version: options.version,
    archives,
  });
  // Bug cause: publishing archives only by version/fileName could not distinguish content across repeated builds of one version,
  // so both the Desktop cache and direct remote downloads could silently reuse an old package. A standalone descriptor pins this round's content identity.
  const descriptorPath = join(
    options.versionReleaseDir,
    SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME,
  );
  const temporaryDescriptorPath = `${descriptorPath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const descriptorText = `${JSON.stringify(descriptor, null, 2)}\n`;
    await writeFile(temporaryDescriptorPath, descriptorText, "utf8");
    await rename(temporaryDescriptorPath, descriptorPath);
    // 45b: the fingerprint of this descriptor, for the desktop build to pin (SPARK_SOURCE_SERVER_DESCRIPTOR_SHA256).
    await writeFile(
      `${descriptorPath}.sha256`,
      `${createHash("sha256").update(descriptorText, "utf8").digest("hex")}\n`,
      "utf8",
    );
  } finally {
    await rm(temporaryDescriptorPath, { force: true }).catch(() => undefined);
  }
  return collected;
}
