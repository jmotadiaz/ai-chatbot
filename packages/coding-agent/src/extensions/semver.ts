export type Semver = readonly [major: number, minor: number, patch: number];

export function parseSemver(raw: string): Semver | null {
  const match = raw.trim().match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [
    Number.parseInt(match[1], 10),
    Number.parseInt(match[2], 10),
    Number.parseInt(match[3], 10),
  ];
}

export function compareSemver(a: Semver, b: Semver): -1 | 0 | 1 {
  for (let i = 0; i < 3; i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
}

export function isSemverAtLeast(actual: Semver, minimum: Semver): boolean {
  return compareSemver(actual, minimum) >= 0;
}

export function formatSemver(version: Semver): string {
  return `${version[0]}.${version[1]}.${version[2]}`;
}
