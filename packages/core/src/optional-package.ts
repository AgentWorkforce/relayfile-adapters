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

function isMissingPackage(error: unknown, name: string): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const code = (error as NodeJS.ErrnoException).code;
  return (
    (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") &&
    // Require the quoted name so a missing transitive dependency is not misreported.
    [`'${name}'`, `"${name}"`, `'${name}/`, `"${name}/`].some((quoted) =>
      error.message.split("\n", 1)[0]!.includes(quoted)
    )
  );
}
