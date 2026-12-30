/**
 * The hook functions `requirePolicy` has returned, so `bodyParserPlugin` can tell when a route has
 * one of them running after its body is read. Not exported from the package.
 */
export const policyGuards = new WeakSet<object>();
