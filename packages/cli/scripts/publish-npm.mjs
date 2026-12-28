import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const registry = "https://registry.npmjs.org/";
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const preflightScript = join(repo, "packages/cli/scripts/release-preflight.js");

function preflight(args, capture = false) {
  return execFileSync(process.execPath, [preflightScript, ...args], {
    cwd: repo,
    env: { ...process.env, npm_config_prefer_online: "true" },
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
}

function npm(args, capture = false) {
  return execFileSync(
    "npm",
    [...args, `--registry=${registry}`, "--prefer-online"],
    {
      cwd: repo,
      encoding: "utf8",
      stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    },
  );
}

function readArchive(archive, expectedName, version) {
  const manifest = JSON.parse(
    execFileSync("tar", ["-xOf", archive, "package/package.json"], {
      encoding: "utf8",
    }),
  );
  if (manifest.name !== expectedName || manifest.version !== version) {
    throw new Error(`${archive} must contain ${expectedName}@${version}`);
  }
  return manifest;
}

function verifyRegistryArchive({ name, archive }, version) {
  const digest = createHash("sha512")
    .update(readFileSync(archive))
    .digest("base64");
  const integrity = JSON.parse(
    npm(["view", `${name}@${version}`, "dist.integrity", "--json"], true),
  );
  if (integrity !== `sha512-${digest}`) {
    throw new Error(`${name}@${version} on npm differs from ${archive}`);
  }
}

function main() {
  const [directory, mode, ...extraArgs] = process.argv.slice(2);
  const usage =
    "Usage: node packages/cli/scripts/publish-npm.mjs <archive-dir> [--publish]";
  if (directory === "--help" && !mode) {
    console.log(usage);
    return;
  }
  if (
    !directory ||
    directory.startsWith("-") ||
    (mode && mode !== "--publish") ||
    extraArgs.length
  ) {
    throw new Error(usage);
  }

  const scopeRegistry = npm(["config", "get", "@baisui:registry"], true).trim();
  if (
    scopeRegistry !== "undefined" &&
    `${scopeRegistry.replace(/\/$/, "")}/` !== registry
  ) {
    throw new Error(
      `@baisui:registry is set to ${scopeRegistry}. Use ${registry} for this release.`,
    );
  }

  const { version, tag, core, cli } = JSON.parse(
    preflight(["publish-plan", "--json"], true),
  );
  const packages = [
    {
      ...core,
      key: "core",
      archive: resolve(directory, `baisui-bscf-core-${version}.tgz`),
    },
    {
      ...cli,
      key: "cli",
      archive: resolve(directory, `baisui-bscf-${version}.tgz`),
    },
  ];
  const [, cliArchive] = packages.map(({ name, archive }) =>
    readArchive(archive, name, version),
  );
  if (cliArchive.dependencies?.[core.name] !== version) {
    throw new Error(`Packed CLI must depend on ${core.name}@${version}`);
  }

  // Verify already-published bytes before publishing either package on a retry.
  for (const pkg of packages.filter(({ alreadyOnNpm }) => alreadyOnNpm)) {
    verifyRegistryArchive(pkg, version);
  }

  const publish = mode === "--publish";
  if (publish && packages.some((pkg) => pkg.publish)) {
    npm(["whoami"]);
  }

  for (const pkg of packages) {
    if (pkg.publish) {
      const args = [
        "publish",
        pkg.archive,
        "--access=public",
        `--tag=${tag}`,
        "--no-provenance",
      ];
      if (!publish) args.push("--dry-run");
      npm(args);
    } else {
      console.log(
        `Registry already has the same archive for ${pkg.name}@${version}`,
      );
    }
    if (publish) {
      preflight(["verify-npm", "--package", pkg.key]);
      verifyRegistryArchive(pkg, version);
    }
  }
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
