// The KNOTRI kernel is the product's own layer: it must not depend on the repository it ships in,
// and it must not name any execution backend. Both rules are cheap to state and easy to break by
// accident, so they are checked instead of documented-only.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const KERNEL_SRC = path.join(root, "packages/knotri/src");
const KERNEL_PACKAGE = path.join(root, "packages/knotri/package.json");

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

test("the kernel imports nothing from the host repository", () => {
  const offenders = [];
  for (const file of sourceFiles(KERNEL_SRC)) {
    const text = readFileSync(file, "utf8");
    if (/from\s+"@rakazo\//.test(text)) offenders.push(path.relative(root, file));
  }
  assert.deepEqual(
    offenders,
    [],
    `The kernel must stay extractable: replace these @rakazo imports with local modules. Offenders: ${offenders.join(", ")}`,
  );
});

test("the kernel never names an execution backend", () => {
  const offenders = [];
  for (const file of sourceFiles(KERNEL_SRC)) {
    const text = readFileSync(file, "utf8");
    if (/rakazo/i.test(text)) offenders.push(path.relative(root, file));
  }
  assert.deepEqual(
    offenders,
    [],
    `Backends live under packages/adapters: declare capabilities instead of naming a provider. Offenders: ${offenders.join(", ")}`,
  );
});

test("the kernel package depends only on its schema library", () => {
  const manifest = JSON.parse(readFileSync(KERNEL_PACKAGE, "utf8"));
  assert.deepEqual(
    Object.keys(manifest.dependencies ?? {}),
    ["zod"],
    "A new runtime dependency makes the kernel harder to extract; keep it to zod or move the need into an adapter.",
  );
  assert.ok(
    statSync(path.join(KERNEL_SRC, "index.ts")).isFile(),
    "The kernel needs a single public entry point",
  );
});

// The three layers around the kernel are one-way: contracts know nothing, the store knows contracts
// and Prisma, the bridge knows the store, and the API knows the bridge. Each rule below is a way to
// break that order by accident while the code still compiles.
const LAYERS = {
  store: path.join(root, "packages/db/src/knotri"),
  bridge: path.join(root, "packages/adapters/src/knotri"),
  api: path.join(root, "apps/api/src/knotri"),
  contracts: path.join(root, "packages/contracts/src/knotri"),
};

function importsOf(directory) {
  return sourceFiles(directory).map((file) => ({
    file: path.relative(root, file),
    text: readFileSync(file, "utf8"),
  }));
}

test("the store never reaches up into the bridge or the API", () => {
  const offenders = importsOf(LAYERS.store)
    .filter(({ text }) => /from\s+"@rakazo\/adapters"|from\s+"\.\.\/\.\.\/apps\//.test(text))
    .map(({ file }) => file);
  assert.deepEqual(
    offenders,
    [],
    `The store is a dependency of the bridge, not the other way round. Offenders: ${offenders.join(", ")}`,
  );
});

test("the bridge talks to Rakazo only through its own modules and the store", () => {
  const offenders = importsOf(LAYERS.bridge)
    .filter(({ text }) => /from\s+"@rakazo\/db\/src|from\s+"\.\.\/\.\.\/\.\.\/apps\//.test(text))
    .map(({ file }) => file);
  assert.deepEqual(
    offenders,
    [],
    `Reach Rakazo through @rakazo/db exports. Offenders: ${offenders.join(", ")}`,
  );
});

test("the API layer owns no Prisma of its own", () => {
  const offenders = importsOf(LAYERS.api)
    .filter(
      ({ file, text }) =>
        /from\s+"@prisma\//.test(text) &&
        // Tests build their own client to reach a real database; production code may not.
        !file.endsWith(".test.ts"),
    )
    .map(({ file }) => file);
  assert.deepEqual(
    offenders,
    [],
    `Persistence belongs in @rakazo/db. Offenders: ${offenders.join(", ")}`,
  );
});

test("shared contracts depend on zod alone", () => {
  const offenders = importsOf(LAYERS.contracts)
    .filter(({ text }) => /from\s+"@rakazo\/(db|adapters|core)"/.test(text))
    .map(({ file }) => file);
  assert.deepEqual(
    offenders,
    [],
    `Contracts are the lowest layer. Offenders: ${offenders.join(", ")}`,
  );
});
