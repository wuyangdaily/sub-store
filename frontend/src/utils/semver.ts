import semverCoerce from 'semver/functions/coerce';
import semverGteFn from 'semver/functions/gte';
import semverGt from 'semver/functions/gt';

const normalizeVersion = (version?: string | null) => {
  return typeof version === 'string' ? semverCoerce(version)?.version || null : null;
};

export const semverGtVersion = (versionA?: string | null, versionB?: string | null): boolean => {
  const normalizedVersionA = normalizeVersion(versionA);
  const normalizedVersionB = normalizeVersion(versionB);

  if (!normalizedVersionA || !normalizedVersionB) {
    return false;
  }

  return semverGt(normalizedVersionA, normalizedVersionB);
};

export const semverGte = (versionA?: string | null, versionB?: string | null): boolean => {
  const normalizedVersionA = normalizeVersion(versionA);
  const normalizedVersionB = normalizeVersion(versionB);

  if (!normalizedVersionA || !normalizedVersionB) {
    return false;
  }

  return semverGteFn(normalizedVersionA, normalizedVersionB);
};
