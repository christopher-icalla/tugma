/** Something in the command or its settings is wrong. Exit code 1. */
export class ConfigError extends Error {}

/** The RPC could not be reached, or answered in a way collection can't trust. Exit code 3. */
export class ProviderError extends Error {}

/** What the RPC says now contradicts what is stored. Nothing is overwritten. Exit code 4. */
export class IntegrityError extends Error {}

export const EXIT = Object.freeze({ OK: 0, USAGE: 1, GAP: 2, PROVIDER: 3, INTEGRITY: 4 });

export function exitCodeFor(error) {
  if (error instanceof ConfigError) return EXIT.USAGE;
  if (error instanceof IntegrityError) return EXIT.INTEGRITY;
  return EXIT.PROVIDER;
}
