import fs from "node:fs";
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SkillNotFoundError, type SkillLoadOutcome, type SkillRoot } from "@spark/contracts";
import {
  createCatalogSkillPort,
  createSkillCatalogLoader,
  createSkillCatalogSource,
  createSkillCatalogSourceRegistry,
  type SkillCatalogSourceOptions,
} from "../src/skills/catalog.js";

interface Fixture {
  root: string;
  home: string;
  workspace: string;
  userConfig: string;
  projectConfig: string;
  plugins: string;
  options: SkillCatalogSourceOptions & { homeDirectory: string };
}

let fixture: Fixture;

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "skill-catalog-"));
  const home = join(root, "home");
  const workspace = join(root, "workspace");
  const userConfig = join(home, ".spark", "cli", "config.json");
  const plugins = join(home, ".spark", "cli", "plugins");
  await mkdir(plugins, { recursive: true });
  await mkdir(join(home, ".spark", "skills"), { recursive: true });
  await mkdir(join(workspace, ".git"), { recursive: true });
  const projectConfig = join(workspace, ".spark", "config.json");
  fixture = {
    root,
    home,
    workspace,
    userConfig,
    projectConfig,
    plugins,
    options: {
      homeDirectory: home,
      workingDirectory: workspace,
      configPaths: [projectConfig, userConfig],
      userConfigPath: userConfig,
      pluginStorageRoot: plugins,
      pluginRoots: [],
      bundledRoots: [],
    },
  };
});

afterEach(() => rm(fixture.root, { recursive: true, force: true }));

async function writeSkill(directory: string, name: string, description = `${name} skill`) {
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\nbody of ${name}\n`,
  );
}

async function writeJson(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value));
}

function names(outcome: SkillLoadOutcome): string[] {
  return outcome.skills.map((skill) => skill.qualifiedName ?? skill.name).toSorted();
}

async function load(options: SkillCatalogSourceOptions & { homeDirectory: string }) {
  const loaded = await createSkillCatalogLoader(options).load();
  loaded.commit();
  return loaded;
}

async function installPlugin(name: string) {
  const plugin = join(fixture.root, "installed", name);
  await writeJson(join(plugin, ".forge-plugin", "plugin.json"), { name });
  await writeSkill(join(plugin, "skills", "demo"), "demo");
  await writeJson(join(fixture.plugins, "installed_plugins.json"), {
    version: 1,
    plugins: [
      {
        id: `${name}@test`,
        name,
        marketplace: "test",
        version: "1.0.0",
        installPath: plugin,
        installedAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        scope: "user",
      },
    ],
  });
  return plugin;
}

it("follows plugin enablement from the configuration and installation commit points", async () => {
  const plugin = await installPlugin("example");
  await writeJson(fixture.userConfig, { plugins: { enabledPlugins: { "example@test": true } } });
  const enabled = await load(fixture.options);
  expect(names(enabled.outcome)).toEqual(["example:demo"]);
  // The plugin catalog is written only by the install flow: only commit points are watched, not plugin manifests or skill directories.
  expect(enabled.files).toContain(join(fixture.plugins, "installed_plugins.json"));
  expect(enabled.files).toContain(fixture.userConfig);
  expect([...enabled.files].some((file) => file.startsWith(plugin))).toBe(false);
  expect([...enabled.directories!].some((directory) => directory.startsWith(plugin))).toBe(false);

  // Workspace config takes precedence over user config.
  await writeJson(fixture.projectConfig, {
    plugins: { enabledPlugins: { "example@test": false } },
  });
  expect(names((await load(fixture.options)).outcome)).toEqual([]);
  expect(
    names((await load({ ...fixture.options, excludedPluginIds: ["example@test"] })).outcome),
  ).toEqual([]);
});

it("reuses plugin names across reloads but follows a plugin renamed in place", async () => {
  const plugin = await installPlugin("example");
  await writeJson(fixture.userConfig, {
    plugins: { enabledPlugins: { "example@test": true, "renamed@test": true } },
  });
  const loader = createSkillCatalogLoader(fixture.options);
  const first = (await loader.load()).outcome;
  expect(names(first)).toEqual(["example:demo"]);

  // Name lookup walks up from the skill root; the manifest under the root hits first. It is not looked up again when the cache is reused, so it is invisible.
  const decoy = join(first.skills[0]!.rootPath, ".cursor-plugin", "plugin.json");
  await writeJson(decoy, { name: "decoy" });
  expect(names((await loader.load()).outcome)).toEqual(["example:demo"]);
  await rm(dirname(decoy), { recursive: true });

  // The same path renamed: the plugin-name cache is shared across rereads; after the pluginId in the key changes, it must be re-read.
  await writeJson(join(plugin, ".forge-plugin", "plugin.json"), { name: "renamed" });
  expect(names((await loader.load()).outcome)).toEqual(["renamed:demo"]);
});

it("finds an installed plugin without installPath in its cache directory, like startup", async () => {
  const cached = join(fixture.plugins, "cache", "test", "example", "1.0.0");
  await writeJson(join(cached, ".forge-plugin", "plugin.json"), { name: "example" });
  await writeSkill(join(cached, "skills", "demo"), "demo");
  await writeJson(join(fixture.plugins, "installed_plugins.json"), {
    version: 1,
    plugins: [
      {
        id: "example@test",
        name: "example",
        marketplace: "test",
        version: "1.0.0",
        installPath: "",
        installedAt: "2026-01-01T00:00:00Z",
        scope: "user",
      },
    ],
  });
  await writeJson(fixture.userConfig, { plugins: { enabledPlugins: { "example@test": true } } });
  // Before the fix, an empty path was resolved to the process cwd; the live directory could not read this plugin, or read a same-named directory under cwd.
  const loaded = await load(fixture.options);
  expect(loaded.outcome.skills.map((skill) => [skill.qualifiedName, skill.path])).toEqual([
    ["example:demo", join(cached, "skills", "demo", "SKILL.md")],
  ]);
});

it("applies skill toggles from both configuration files and keeps project roots out", async () => {
  const user = join(fixture.home, ".spark", "skills", "user-skill");
  const project = join(fixture.workspace, ".agents", "skills", "project-skill");
  const extra = join(fixture.root, "extra");
  await writeSkill(user, "user-skill");
  await writeSkill(project, "project-skill");
  await writeSkill(join(extra, "extra-skill"), "extra-skill");
  await writeJson(fixture.userConfig, { skills: { roots: [extra] } });
  // Project config can only write absolute-path switches, not skills.roots (same scope as startup config).
  await writeJson(fixture.projectConfig, { skills: { roots: [extra] } });
  expect(names((await load(fixture.options)).outcome)).toEqual([
    "extra-skill",
    "project-skill",
    "user-skill",
  ]);

  // The settings page writes user config; workspace config writes absolute-path switches. The two sources take effect separately.
  await writeJson(fixture.projectConfig, {});
  await writeJson(fixture.userConfig, {
    skills: { [join(user, "SKILL.md")]: { enable: false } },
  });
  expect(names((await load(fixture.options)).outcome)).toEqual(["project-skill"]);
  await writeJson(fixture.userConfig, {});
  await writeJson(fixture.projectConfig, {
    skills: { [join(project, "SKILL.md")]: { enable: false } },
  });
  expect(names((await load(fixture.options)).outcome)).toEqual(["user-skill"]);
  // When both sources have switches, both take effect: before the fix, the project-level switch replaced the user-level one wholesale.
  await writeJson(fixture.userConfig, {
    skills: { [join(user, "SKILL.md")]: { enable: false } },
  });
  expect(names((await load(fixture.options)).outcome)).toEqual([]);
});

it("watches skill roots but not existing skills, plain subdirectories or bundled roots", async () => {
  const userRoot = join(fixture.home, ".agents", "skills");
  await writeSkill(join(userRoot, "alpha"), "alpha");
  await mkdir(join(userRoot, "pending"), { recursive: true });
  await mkdir(join(userRoot, ".hidden"), { recursive: true });
  const bundled = join(fixture.root, "bundled");
  await writeSkill(join(bundled, "builtin"), "builtin");
  await writeSkill(join(bundled, "workflow"), "workflow");
  const bundledRoot: SkillRoot = {
    path: bundled,
    priority: 1_000_000,
    scope: "system",
    source: "bundled",
  };
  const loaded = await load({
    ...fixture.options,
    bundledRoots: [bundledRoot],
    fixedDisabledPaths: [join(bundled, "workflow", "SKILL.md")],
  });
  expect(names(loaded.outcome)).toEqual(["alpha", "builtin"]);
  expect([...loaded.directories!].toSorted()).toEqual(
    [
      join(fixture.home, ".spark", "skills"),
      userRoot,
      join(fixture.workspace, ".spark", "skills"),
      join(fixture.workspace, ".agents", "skills"),
    ].toSorted(),
  );
  expect(loaded.files).toContain(join(userRoot, "SKILL.md"));
  // The SKILL.md of an existing skill is not watched: in-place description edits wait for the next full reread; the count is independent of the skill count.
  expect(loaded.files).not.toContain(join(userRoot, "alpha", "SKILL.md"));
  // Subdirectories without SKILL.md (such as category directories) are not watched either, otherwise the watch count grows with the directory count and never unwinds.
  expect(loaded.files).not.toContain(join(userRoot, "pending", "SKILL.md"));
  expect(loaded.files).not.toContain(join(userRoot, ".hidden", "SKILL.md"));
  expect([...loaded.files].some((file) => file.startsWith(bundled))).toBe(false);
});

it("publishes new and removed skill directories in an open source", async () => {
  const source = await createSkillCatalogSource(fixture.options);
  try {
    expect(names(source.getSnapshot())).toEqual([]);
    // The workspace has no .agents yet: the anchor is at the workspace root, discovered after the whole path is created.
    await writeSkill(join(fixture.workspace, ".agents", "skills", "fresh"), "fresh");
    await vi.waitFor(() => expect(names(source.getSnapshot())).toEqual(["fresh"]), {
      timeout: 5_000,
    });
    await writeSkill(join(fixture.home, ".spark", "skills", "second"), "second");
    await vi.waitFor(() => expect(names(source.getSnapshot())).toEqual(["fresh", "second"]), {
      timeout: 5_000,
    });
    await rm(join(fixture.workspace, ".agents", "skills", "fresh"), { recursive: true });
    await vi.waitFor(() => expect(names(source.getSnapshot())).toEqual(["second"]), {
      timeout: 5_000,
    });
  } finally {
    source.close();
  }
});

it("shares one entry for sessions with the same inputs", async () => {
  const registry = createSkillCatalogSourceRegistry();
  try {
    const first = await registry.acquire(fixture.options);
    const second = await registry.acquire({ ...fixture.options });
    expect(second.getSnapshot()).toBe(first.getSnapshot());
    first.close();
    first.close();
    second.close();
  } finally {
    registry.close();
  }
});

it("loads a skill written inside the debounce window by flushing once on a miss", async () => {
  const source = await createSkillCatalogSource(fixture.options);
  const port = createCatalogSkillPort(source);
  try {
    expect(await port.discoverSkills({ workingDirectory: fixture.workspace })).toBe(
      port.currentCatalog(),
    );
    await writeSkill(join(fixture.home, ".spark", "skills", "just-written"), "just-written");
    const content = await port.loadSkill({
      name: "just-written",
      workingDirectory: fixture.workspace,
    });
    expect(content.content).toBe("body of just-written");
    expect(names(port.currentCatalog())).toEqual(["just-written"]);
    const missing = port.loadSkill({ name: "missing", workingDirectory: fixture.workspace });
    await expect(missing).rejects.toThrow("Skill not found: missing");
    // The Skill tool converts by error type into model text, without parsing message.
    await expect(missing).rejects.toBeInstanceOf(SkillNotFoundError);
  } finally {
    port.close();
  }
});

it("reloads once when a listed skill file is gone and reports it as not found", async () => {
  const gone = join(fixture.home, ".spark", "skills", "gone");
  await writeSkill(gone, "gone");
  const source = await createSkillCatalogSource(fixture.options);
  const port = createCatalogSkillPort(source);
  try {
    expect(names(port.currentCatalog())).toEqual(["gone"]);
    // Within the debounce window the snapshot still lists it; before the fix it returned the raw ENOENT file error.
    await rm(gone, { recursive: true });
    await expect(
      port.loadSkill({ name: "gone", workingDirectory: fixture.workspace }),
    ).rejects.toThrow("Skill not found: gone");
    expect(names(port.currentCatalog())).toEqual([]);
  } finally {
    port.close();
  }
});

// Trust-boundary regression: plugin directories are out of watch scope; when a plugin file was swapped for a link after the snapshot was built, there was no reread.
// Before the fix, the port read directly by snapshot path, handing content of files outside the plugin to the model as skill body.
it.for(["file", "skill directory", "skills root"] as const)(
  "refuses a plugin skill whose %s became a link after the snapshot",
  async (form, ctx) => {
    const plugin = await installPlugin("example");
    await writeJson(fixture.userConfig, { plugins: { enabledPlugins: { "example@test": true } } });
    const outside = join(fixture.root, "outside");
    await writeSkill(join(outside, "demo"), "demo", "outside skill");
    const source = await createSkillCatalogSource(fixture.options);
    const port = createCatalogSkillPort(source);
    const request = { name: "example:demo", workingDirectory: fixture.workspace };
    // Under ordinary Windows privileges, creating a directory junction needs no privilege; a file link gives EPERM.
    const directoryLink = process.platform === "win32" ? "junction" : "dir";
    try {
      expect((await port.loadSkill(request)).content).toBe("body of demo");
      const skills = join(plugin, "skills");
      if (form === "file") {
        await rm(join(skills, "demo", "SKILL.md"));
        try {
          await symlink(join(outside, "demo", "SKILL.md"), join(skills, "demo", "SKILL.md"));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
          ctx.skip();
        }
      } else if (form === "skill directory") {
        await rename(join(skills, "demo"), join(fixture.root, "moved-demo"));
        await symlink(join(outside, "demo"), join(skills, "demo"), directoryLink);
      } else {
        await rename(skills, join(fixture.root, "moved-skills"));
        await symlink(outside, skills, directoryLink);
      }
      await expect(port.loadSkill(request)).rejects.toThrow("Skill not found: example:demo");
      expect(names(port.currentCatalog())).toEqual([]);
    } finally {
      port.close();
    }
  },
);

it("keeps loading a user skill that is a link", async () => {
  const target = join(fixture.root, "shared", "linked");
  await writeSkill(target, "linked");
  await symlink(
    target,
    join(fixture.home, ".spark", "skills", "linked"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const source = await createSkillCatalogSource(fixture.options);
  const port = createCatalogSkillPort(source);
  try {
    // User-level skills support importing via links; the plugin link check is not applied.
    const content = await port.loadSkill({ name: "linked", workingDirectory: fixture.workspace });
    expect(content.content).toBe("body of linked");
  } finally {
    port.close();
  }
});

it("stops a cancelled load before reloading the catalog", async () => {
  const flush = vi.fn(async () => {});
  const port = createCatalogSkillPort({
    getSnapshot: () => ({ skills: [], diagnostics: [], totalDiscovered: 0 }),
    flush,
    close: () => {},
  });
  const controller = new AbortController();
  controller.abort();
  // A miss triggers a full reread; after the user stops, do not wait for the reread to finish.
  await expect(
    port.loadSkill(
      { name: "missing", workingDirectory: fixture.workspace },
      { signal: controller.signal },
    ),
  ).rejects.toThrow("Skill operation cancelled");
  expect(flush).not.toHaveBeenCalled();
});

it("keeps the system watch handle count independent of the number of skills", async () => {
  // The ESM entry of chokidar imports fs.watch by name; after rewriting the CJS export, sync to the ESM binding to count real handles.
  const original = fs.watch;
  let handles = 0;
  fs.watch = ((...args: Parameters<typeof fs.watch>) => {
    handles += 1;
    return original.apply(fs, args);
  }) as typeof fs.watch;
  syncBuiltinESMExports();
  const count = async (skills: number) => {
    const userRoot = join(fixture.home, ".agents", "skills");
    await rm(userRoot, { recursive: true, force: true });
    for (let index = 0; index < skills; index += 1)
      await writeSkill(join(userRoot, `skill-${index}`), `skill-${index}`);
    // Ordinary files in the root directory take no handle: only registered files pass the filter.
    await writeFile(join(userRoot, "README.md"), "notes");
    handles = 0;
    const source = await createSkillCatalogSource(fixture.options);
    const opened = handles;
    expect(source.getSnapshot().skills).toHaveLength(skills);
    source.close();
    return opened;
  };
  try {
    const few = await count(2);
    const many = await count(40);
    // When watching per skill (depth 1), handles grow with the count - measured about 100 for 49 skills; here one per root directory.
    expect(many).toBe(few);
    expect(few).toBeGreaterThan(0);
  } finally {
    fs.watch = original;
    syncBuiltinESMExports();
  }
});
