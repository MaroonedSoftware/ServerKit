import { z } from 'zod';

/**
 * Zod schema that accepts a string ending with "n" (e.g. "100n"), of at most 1000 digits, and transforms it to a
 * native bigint. Use this instead of z.bigint() for JSON request/response schemas, since JSON cannot represent
 * bigint natively. It refuses a value that is already a bigint, so do not combine it with a JSON reviver that
 * converts them first; use z.bigint() there.
 */
export const zBigint = () =>
  z
    .string()
    .regex(/^-?\d{1,1000}n$/, 'Expected a bigint string (e.g. "100n")')
    .transform(val => BigInt(val.slice(0, -1)));
