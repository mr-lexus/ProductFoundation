import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);

test("workspace consumers see compiled outputs and newly added frontend source without reinstalling", async () => {
  assert.ok(process.env.npm_execpath, "Run through pnpm test:tooling.");
  const directory = await mkdtemp(path.join(tmpdir(), "foundation-workspace-build-"));
  const workspace = await readFile(new URL("../pnpm-workspace.yaml", import.meta.url), "utf8");
  const { packageManager } = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8")
  );
  const shell = JSON.parse(
    await readFile(new URL("../apps/web/package.json", import.meta.url), "utf8")
  );
  const pnpm = (...args) =>
    exec(process.execPath, [process.env.npm_execpath, ...args], {
      cwd: directory,
      timeout: 60_000,
      env: { ...process.env, CI: "true" }
    });
  async function fixture(name, manifest, files = {}) {
    const target = path.join(directory, "packages", name);
    await mkdir(target, { recursive: true });
    await writeFile(
      path.join(target, "package.json"),
      JSON.stringify({ name: `@fixture/${name}`, version: "1.0.0", type: "module", ...manifest })
    );
    for (const [file, content] of Object.entries(files))
      await writeFile(path.join(target, file), content);
  }
  try {
    await writeFile(
      path.join(directory, "package.json"),
      JSON.stringify({ private: true, packageManager })
    );
    // Real frontend peer variants require injected copies. Force that layout without
    // downloading React or the editor dependency graph into this small fixture.
    await writeFile(
      path.join(directory, "pnpm-workspace.yaml"),
      `${workspace}\ndedupeInjectedDeps: false\n`
    );
    await fixture(
      "contracts",
      {
        exports: "./dist/index.js",
        files: ["dist"],
        scripts: { "build:package": "node build.mjs" }
      },
      {
        "build.mjs": `import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
await rm('dist', { recursive: true, force: true });
await mkdir('dist');
await writeFile('dist/index.js', 'export default ' + await readFile('version.txt', 'utf8'));
`,
        "version.txt": "1"
      }
    );
    await fixture(
      "frontend-app",
      {
        name: "@app/frontend-app",
        exports: "./index.js",
        dependencies: { "@fixture/contracts": "workspace:*" }
      },
      { "index.js": "export { default } from '@fixture/contracts';" }
    );
    await fixture("web", {
      dependencies: { "@app/frontend-app": shell.dependencies["@app/frontend-app"] }
    });
    await pnpm("install", "--offline", "--ignore-scripts");
    for (const version of [1, 2]) {
      await writeFile(path.join(directory, "packages/contracts/version.txt"), String(version));
      await pnpm("--filter", "@fixture/contracts", "build:package");
      const { stdout } = await pnpm(
        "--filter",
        "@fixture/web",
        "exec",
        "node",
        "--input-type=module",
        "-e",
        "import value from '@app/frontend-app'; console.log(value)"
      );
      assert.equal(stdout.trim(), String(version));
    }
    await writeFile(
      path.join(directory, "packages/frontend-app/added.js"),
      "export const added = 3;"
    );
    await writeFile(
      path.join(directory, "packages/frontend-app/index.js"),
      "export { default } from '@fixture/contracts'; export { added } from './added.js';"
    );
    const { stdout } = await pnpm(
      "--filter",
      "@fixture/web",
      "exec",
      "node",
      "--input-type=module",
      "-e",
      "import { added } from '@app/frontend-app'; console.log(added)"
    );
    assert.equal(stdout.trim(), "3");
  } finally {
    const target = path.resolve(directory);
    assert.ok(
      target.startsWith(`${path.resolve(tmpdir())}${path.sep}`) &&
        path.basename(target).startsWith("foundation-workspace-build-")
    );
    await rm(target, { recursive: true, force: true });
  }
});
