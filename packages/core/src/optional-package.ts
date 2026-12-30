import { createRequire } from "node:module";
import { join, resolve } from "node:path";

/**
 * `require` functions for the projects an optional package may be installed in.
 * adapter-core's own location cannot see a package that only the calling
 * project has: Yarn Plug'n'Play and unhoisted pnpm workspaces refuse it, and in
 * any workspace the root may hold a different version.
 */
export function projectRequires(...dirs: string[]): NodeJS.Require[] {
  return [...new Set([...dirs, process.cwd()].map((dir) => resolve(dir)))].map((dir) =>
    createRequire(join(dir, "noop.js"))
  );
}

/**
 * Build-time tooling packages are not installed with adapter-core. They are
 * resolved on first use; this turns a failed resolution into an actionable
 * error and passes every other failure through unchanged.
 */
export function describeMissingPackage(
  error: unknown,
  name: string,
  installSpec: string,
  feature: string
): unknown {
  if (!isMissingPackage(error, name)) {
    return error;
  }
  return new Error(
    `${feature} requires "${name}", which @relayfile/adapter-core does not install. ` +
      `Install it alongside adapter-core: npm install ${installSpec}`,
    { cause: error }
  );
}

export function isMissingPackage(error: unknown, name: string): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const { code, data } = error as NodeJS.ErrnoException & { data?: { request?: unknown } };
  if (code !== "ERR_MODULE_NOT_FOUND" && code !== "MODULE_NOT_FOUND") {
    return false;
  }
  // Yarn Plug'n'Play words its errors differently but reports the request.
  if (typeof data?.request === "string") {
    return data.request === name || data.request.startsWith(`${name}/`);
  }
  return (
    // Require the quoted name so a missing transitive dependency is not misreported.
    [`'${name}'`, `"${name}"`, `'${name}/`, `"${name}/`].some((quoted) =>
      error.message.split("\n", 1)[0]!.includes(quoted)
    )
  );
}
