import { ServerkitError } from '@maroonedsoftware/errors';

/**
 * What guards the SCIM routes: at least one guard in the transport's own shape, or `'none'` to
 * mount them open, for a deployment that authenticates the mountpoint some other way.
 */
export type ScimRouteGuards<TGuard> = TGuard[] | 'none';

/**
 * Resolve the `routeGuards` option to the list to mount. The SCIM routes create and delete accounts,
 * so leaving the option out, or passing an empty list, is an error rather than an open mountpoint.
 *
 * @param routeGuards - The option as the caller passed it.
 * @returns The guards, empty only for `'none'`.
 * @throws {ServerkitError} When the option is missing or empty.
 */
export const resolveScimRouteGuards = <TGuard>(routeGuards: ScimRouteGuards<TGuard> | undefined): TGuard[] => {
  if (routeGuards === 'none') return [];
  if (routeGuards === undefined || routeGuards.length === 0) {
    throw new ServerkitError(
      "SCIM routes need routeGuards, e.g. [requireScimScope('scim')]. Pass routeGuards: 'none' to mount them without authentication.",
    );
  }
  return routeGuards;
};
