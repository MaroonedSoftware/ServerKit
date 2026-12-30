import { scimError } from '../errors/scim.error.js';
import { parseScimFilter } from '../filter/filter.parser.js';
import type { ScimFilterNode } from '../filter/filter.ast.js';
import type { ScimAttributeDefinition } from '../schemas/schema.types.js';
import type { ScimPatchOp, ScimPatchOpKind } from '../types/patch.op.js';
import { type AttributeScope, coreScope, extensionScope, splitSchemaUrn, subScope } from './patch.attributes.js';

/** SCIM allows an attribute and one sub-attribute below a resource. The rest is slack for non-standard nesting. */
const MAX_PATH_SEGMENTS = 10;

/** Characters in a path, or in a key of a pathless value. The longest standard path, URN and filter included, is well under half of this. */
const MAX_PATH_LENGTH = 512;

/**
 * Apply a SCIM PATCH operation list to a resource (RFC 7644 §3.5.2).
 * Returns a *new* object — neither the resource nor the operations are mutated.
 *
 * Supports the standard `add` / `replace` / `remove` operations and the path
 * mini-language including dotted sub-attributes, value-path filters
 * (e.g. `emails[type eq "work"].value`), and paths qualified by a schema URN.
 *
 * Attributes of the bundled User, Group, and Enterprise User schemas are matched
 * case-insensitively and stored under their schema name, and `"True"` / `"False"`
 * sent for a boolean one is stored as a boolean. Other attributes are matched
 * exactly as sent.
 *
 * `remove` with a `value` on a multi-valued attribute removes the listed
 * elements, which is how Entra ID removes group members. Without a `value` it
 * removes the attribute.
 *
 * @throws {ScimError} 400 for a malformed operation or path, or a value-path
 *   filter that matches nothing.
 */
export const applyScimPatch = <T extends Record<string, unknown>>(resource: T, ops: ScimPatchOp[]): T => {
  // Cloned once, then edited in place: copying per operation would make a long list quadratic.
  const next: Record<string, unknown> = structuredClone(resource);
  for (const op of ops) applyOne(next, op);
  return next as T;
};

const applyOne = (resource: Record<string, unknown>, op: ScimPatchOp): void => {
  if (!isPlainObject(op)) {
    throw scimError(400, 'invalidSyntax', 'Bad Request').withDetails({ message: 'Each PATCH operation must be an object' });
  }
  const kind = normaliseOpKind(op.op);
  // Cloned so a later operation editing the stored value does not reach the caller's request.
  const value = structuredClone(op.value);

  if (op.path === undefined || op.path === null || op.path === '') {
    if (kind === 'remove') {
      throw scimError(400, 'noTarget', 'Bad Request').withDetails({ message: '"remove" requires a path' });
    }
    if (!isPlainObject(value)) {
      throw scimError(400, 'invalidValue', 'Bad Request').withDetails({ message: 'Pathless add/replace requires an object value' });
    }
    for (const [key, entry] of Object.entries(value)) {
      assertPathLength(key);
      // Entra and Okta put whole paths in the keys of a pathless operation.
      if (!Object.hasOwn(resource, key) && PATH_KEY.test(key)) applyAtPath(resource, parsePatchPath(key), kind, entry);
      else mergeAttribute(resource, key, coreScope, kind, entry);
    }
    return;
  }

  if (typeof op.path !== 'string') {
    throw scimError(400, 'invalidPath', 'Bad Request').withDetails({ message: 'PATCH path must be a string' });
  }
  assertPathLength(op.path);
  applyAtPath(resource, parsePatchPath(op.path), kind, value);
};

/** A key that is a path rather than a plain attribute name: URN-qualified, dotted, or filtered. */
const PATH_KEY = /^(?:urn:|[A-Za-z$][\w$-]*[.[])/i;

const normaliseOpKind = (op: ScimPatchOp['op']): ScimPatchOpKind => {
  const lower = String(op).toLowerCase();
  if (lower === 'add' || lower === 'replace' || lower === 'remove') return lower;
  throw scimError(400, 'invalidSyntax', 'Bad Request').withDetails({ message: `Unknown PATCH op "${op}"` });
};

interface ParsedPath {
  /** Resource key of the schema extension the path is under. */
  extension?: string;
  /** Attribute, possibly with sub-attribute segments. Empty only when the path is an extension's URN alone. */
  segments: string[];
  /** Optional value-path filter applied to the leaf attribute. */
  filter?: ScimFilterNode;
  /** Sub-attribute applied after the value-path filter (e.g. `.value`). */
  filterSubAttr?: string;
}

const invalidPath = (message: string) => scimError(400, 'invalidPath', 'Bad Request').withDetails({ message });

/** Runs before a path reaches any parsing, so that the cost of parsing one is bounded. */
const assertPathLength = (path: string): void => {
  if (path.length > MAX_PATH_LENGTH) throw invalidPath(`PATCH path is longer than ${MAX_PATH_LENGTH} characters`);
};

const splitSegments = (path: string): string[] => {
  // The limit keeps a path of a million dots from allocating a million segments.
  const segments = path.split('.', MAX_PATH_SEGMENTS + 1);
  if (segments.length > MAX_PATH_SEGMENTS) throw invalidPath(`PATCH path has more than ${MAX_PATH_SEGMENTS} segments`);
  return segments.filter(Boolean);
};

const parsePatchPath = (raw: string): ParsedPath => {
  // Split off optional `[...]filter` segment.
  const bracketStart = raw.indexOf('[');
  const { extension, attributePath } = splitSchemaUrn(bracketStart === -1 ? raw : raw.slice(0, bracketStart));
  const segments = splitSegments(attributePath);

  if (bracketStart === -1) {
    if (segments.length === 0 && extension === undefined) throw invalidPath('Empty PATCH path');
    return { extension, segments };
  }

  const bracketEnd = findMatchingBracket(raw, bracketStart);
  if (bracketEnd === -1) throw invalidPath('Unterminated value-path filter');
  if (segments.length === 0) throw invalidPath('Value-path filter requires a target attribute');

  const filter = parseScimFilter(raw.slice(bracketStart + 1, bracketEnd));
  const tail = raw.slice(bracketEnd + 1);

  let filterSubAttr: string | undefined;
  if (tail.length > 0) {
    if (!tail.startsWith('.')) throw invalidPath('Expected "." after value-path filter');
    filterSubAttr = tail.slice(1);
    if (filterSubAttr.length === 0 || /[[.]/.test(filterSubAttr)) throw invalidPath('Invalid sub-attribute after value-path filter');
  }

  return { extension, segments, filter, filterSubAttr };
};

const findMatchingBracket = (input: string, openIndex: number): number => {
  let depth = 0;
  let inString = false;
  for (let i = openIndex; i < input.length; i += 1) {
    const ch = input[i]!;
    if (inString) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
};

/**
 * The key `name` is stored under, and its definition when a bundled schema has
 * one. Attribute names are case-insensitive (RFC 7643 §2.1), so a known one
 * resolves to its schema spelling.
 */
const resolveAttribute = (
  target: Record<string, unknown>,
  name: string,
  scope: AttributeScope,
): { key: string; definition?: ScimAttributeDefinition } => {
  const definition = scope?.get(name.toLowerCase());
  if (!definition) return { key: name };
  const storedAsSent = Object.hasOwn(target, name) && !Object.hasOwn(target, definition.name);
  return { key: storedAsSent ? name : definition.name, definition };
};

/** Own properties only, so `constructor` and `__proto__` read as absent. */
const readOwn = (target: Record<string, unknown>, key: string): unknown => (Object.hasOwn(target, key) ? target[key] : undefined);

const applyAtPath = (resource: Record<string, unknown>, path: ParsedPath, kind: ScimPatchOpKind, value: unknown): void => {
  let target = resource;
  let scope = coreScope;

  if (path.extension !== undefined) {
    if (path.segments.length === 0) {
      applySimpleOp(resource, path.extension, undefined, kind, value);
      return;
    }
    const extension = descend(resource, path.extension, kind);
    if (!extension) return;
    target = extension;
    scope = extensionScope(path.extension);
  }

  const parents = path.segments.slice(0, -1);
  const leaf = path.segments[path.segments.length - 1];
  if (leaf === undefined) throw invalidPath('Empty PATCH path');

  for (const segment of parents) {
    const { key, definition } = resolveAttribute(target, segment, scope);
    const child = descend(target, key, kind);
    if (!child) return;
    target = child;
    scope = subScope(definition);
  }

  const { key, definition } = resolveAttribute(target, leaf, scope);
  if (path.filter) applyFilteredOp(target, key, definition, path.filter, path.filterSubAttr, kind, value);
  else applySimpleOp(target, key, definition, kind, value);
};

/** The object stored at `key`, created when missing. `undefined` when there is nothing below `key` to remove. */
const descend = (target: Record<string, unknown>, key: string, kind: ScimPatchOpKind): Record<string, unknown> | undefined => {
  const child = readOwn(target, key);
  if (isPlainObject(child)) return child;
  if (kind === 'remove') return undefined;
  const created: Record<string, unknown> = {};
  defineOwn(target, key, created);
  return created;
};

const applySimpleOp = (
  target: Record<string, unknown>,
  key: string,
  definition: ScimAttributeDefinition | undefined,
  kind: ScimPatchOpKind,
  value: unknown,
): void => {
  const existing = readOwn(target, key);

  if (kind === 'remove') {
    // RFC 7644 gives `value` no meaning here, but Entra ID names the group
    // members to remove in it, so ignoring it would empty the group.
    if (Array.isArray(existing) && value !== undefined && value !== null) {
      target[key] = withoutListed(existing, Array.isArray(value) ? value : [value]);
    } else {
      delete target[key];
    }
    return;
  }

  const incoming = coerceBooleans(value, definition);
  if (kind === 'add' && incoming !== undefined) {
    if (Array.isArray(existing)) {
      for (const item of Array.isArray(incoming) ? incoming : [incoming]) existing.push(item);
      return;
    }
    if (isPlainObject(existing) && isPlainObject(incoming)) {
      for (const [name, entry] of Object.entries(incoming)) defineOwn(existing, name, entry);
      return;
    }
  }
  defineOwn(target, key, incoming);
};

/**
 * `items` minus those named by `listed`. An entry with a `value`, or a bare
 * scalar, names an element by its `value`; any other object names the elements
 * that carry all of its attributes.
 */
const withoutListed = (items: unknown[], listed: unknown[]): unknown[] => {
  const values = new Set<unknown>();
  const patterns: Record<string, unknown>[] = [];
  for (const entry of listed) {
    if (!isPlainObject(entry)) values.add(entry);
    else if (Object.hasOwn(entry, 'value')) values.add(entry.value);
    else if (Object.keys(entry).length > 0) patterns.push(entry);
  }
  return items.filter(item => {
    if (!isPlainObject(item)) return !values.has(item);
    if (Object.hasOwn(item, 'value') && values.has(item.value)) return false;
    return !patterns.some(pattern => Object.entries(pattern).every(([name, expected]) => readOwn(item, name) === expected));
  });
};

const applyFilteredOp = (
  target: Record<string, unknown>,
  key: string,
  definition: ScimAttributeDefinition | undefined,
  filter: ScimFilterNode,
  subAttr: string | undefined,
  kind: ScimPatchOpKind,
  value: unknown,
): void => {
  const scope = subScope(definition);
  const existing = readOwn(target, key);
  if (!Array.isArray(existing) && (kind !== 'add' || (existing !== undefined && existing !== null))) {
    throw scimError(400, 'noTarget', 'Bad Request').withDetails({ message: `Attribute "${key}" is not multi-valued` });
  }
  const collection: unknown[] = Array.isArray(existing) ? existing : [];

  const matched = new Set<number>();
  collection.forEach((item, index) => {
    if (isPlainObject(item) && evaluateFilter(item, filter, scope)) matched.add(index);
  });

  if (matched.size === 0) {
    if (kind !== 'add') {
      throw scimError(400, 'noTarget', 'Bad Request').withDetails({ message: `No items matched value-path filter on "${key}"` });
    }
    // Nothing to add to, so add the element the filter describes. Carrying its
    // terms over is what lets the next operation with the same filter find it.
    const created: Record<string, unknown> = {};
    seedFromFilter(created, filter, scope);
    if (subAttr !== undefined) setSubAttribute(created, subAttr, scope, value);
    else if (isPlainObject(value)) assignItem(created, value, definition);
    else defineOwn(created, 'value', value);
    collection.push(created);
    defineOwn(target, key, collection);
    return;
  }

  if (kind === 'remove') {
    if (subAttr === undefined) {
      target[key] = collection.filter((_, index) => !matched.has(index));
      return;
    }
    for (const index of matched) {
      const item = collection[index] as Record<string, unknown>;
      delete item[resolveAttribute(item, subAttr, scope).key];
    }
    return;
  }

  for (const index of matched) {
    const item = collection[index] as Record<string, unknown>;
    if (subAttr !== undefined) setSubAttribute(item, subAttr, scope, value);
    else if (isPlainObject(value)) assignItem(item, value, definition);
    else if (kind === 'replace') collection[index] = value;
  }
};

const setSubAttribute = (item: Record<string, unknown>, name: string, scope: AttributeScope, value: unknown): void => {
  const { key, definition } = resolveAttribute(item, name, scope);
  // Cloned because one operation can write the same value into several elements.
  defineOwn(item, key, coerceBooleans(structuredClone(value), definition));
};

const assignItem = (item: Record<string, unknown>, value: Record<string, unknown>, definition: ScimAttributeDefinition | undefined): void => {
  const incoming = coerceBooleans(structuredClone(value), definition) as Record<string, unknown>;
  for (const [name, entry] of Object.entries(incoming)) defineOwn(item, name, entry);
};

/** Set the attributes a filter requires by equality. Terms under `or` and `not` do not determine a value. */
const seedFromFilter = (item: Record<string, unknown>, filter: ScimFilterNode, scope: AttributeScope): void => {
  if (filter.kind === 'logical' && filter.operator === 'and') {
    seedFromFilter(item, filter.left, scope);
    seedFromFilter(item, filter.right, scope);
  } else if (filter.kind === 'comparison' && filter.operator === 'eq' && !filter.attribute.includes('.')) {
    setSubAttribute(item, filter.attribute, scope, filter.value);
  }
};

/** One attribute of a pathless operation: `replace` overwrites it, `add` merges objects deeply and appends to arrays. */
const mergeAttribute = (target: Record<string, unknown>, name: string, scope: AttributeScope, kind: ScimPatchOpKind, value: unknown): void => {
  const { key, definition } = resolveAttribute(target, name, scope);
  const existing = readOwn(target, key);
  if (kind === 'add' && isPlainObject(existing) && isPlainObject(value)) {
    for (const [childName, entry] of Object.entries(value)) mergeAttribute(existing, childName, subScope(definition), kind, entry);
  } else if (kind === 'add' && Array.isArray(existing) && Array.isArray(value)) {
    applySimpleOp(target, key, definition, kind, value);
  } else {
    defineOwn(target, key, coerceBooleans(value, definition));
  }
};

/**
 * Turn `"True"` / `"False"` into booleans where the schema says boolean. Entra ID
 * sends strings, and a stored `"False"` for `active` reads as an active user.
 */
const coerceBooleans = (value: unknown, definition: ScimAttributeDefinition | undefined): unknown => {
  if (!definition) return value;
  if (definition.type === 'boolean' && typeof value === 'string') {
    const lower = value.toLowerCase();
    return lower === 'true' ? true : lower === 'false' ? false : value;
  }
  if (Array.isArray(value)) return value.map(item => coerceBooleans(item, definition));
  if (isPlainObject(value)) {
    for (const child of definition.subAttributes ?? []) {
      if (child.type === 'boolean' && Object.hasOwn(value, child.name)) value[child.name] = coerceBooleans(value[child.name], child);
    }
  }
  return value;
};

/**
 * Assign a key without going through a setter. PATCH values come straight off
 * the request body, and plain assignment to `__proto__` invokes the inherited
 * setter and reparents the object instead of storing an attribute.
 */
const defineOwn = (target: Record<string, unknown>, key: string, value: unknown): void => {
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
};

const evaluateFilter = (item: Record<string, unknown>, filter: ScimFilterNode, scope: AttributeScope): boolean => {
  switch (filter.kind) {
    case 'comparison':
      return evaluateComparison(item, filter.attribute, filter.operator, filter.value, scope);
    case 'logical':
      return filter.operator === 'and'
        ? evaluateFilter(item, filter.left, scope) && evaluateFilter(item, filter.right, scope)
        : evaluateFilter(item, filter.left, scope) || evaluateFilter(item, filter.right, scope);
    case 'not':
      return !evaluateFilter(item, filter.filter, scope);
    case 'valuePath': {
      const { key, definition } = resolveAttribute(item, filter.attribute, scope);
      const nested = readOwn(item, key);
      if (!Array.isArray(nested)) return false;
      return nested.some(child => isPlainObject(child) && evaluateFilter(child, filter.filter, subScope(definition)));
    }
  }
};

const evaluateComparison = (item: Record<string, unknown>, attr: string, op: string, literal: unknown, itemScope: AttributeScope): boolean => {
  let current: unknown = item;
  let scope = itemScope;
  let definition: ScimAttributeDefinition | undefined;
  for (const segment of attr.split('.')) {
    if (!isPlainObject(current)) return false;
    const resolved = resolveAttribute(current, segment, scope);
    current = readOwn(current, resolved.key);
    definition = resolved.definition;
    scope = subScope(definition);
  }
  if (op === 'pr') return current !== undefined && current !== null && current !== '';
  if (current === undefined || current === null) return false;
  const value = coerceBooleans(literal, definition);

  switch (op) {
    case 'eq':
      return equals(current, value, definition);
    case 'ne':
      return !equals(current, value, definition);
    case 'co':
      return typeof current === 'string' && typeof value === 'string' && current.toLowerCase().includes(value.toLowerCase());
    case 'sw':
      return typeof current === 'string' && typeof value === 'string' && current.toLowerCase().startsWith(value.toLowerCase());
    case 'ew':
      return typeof current === 'string' && typeof value === 'string' && current.toLowerCase().endsWith(value.toLowerCase());
    case 'gt':
      return compareScalar(current, value) > 0;
    case 'ge':
      return compareScalar(current, value) >= 0;
    case 'lt':
      return compareScalar(current, value) < 0;
    case 'le':
      return compareScalar(current, value) <= 0;
    default:
      return false;
  }
};

/** Strings compare case-insensitively unless the schema marks the attribute `caseExact`, as it does identifiers. */
const equals = (current: unknown, value: unknown, definition: ScimAttributeDefinition | undefined): boolean => {
  if (definition && !definition.caseExact && typeof current === 'string' && typeof value === 'string') {
    return current.toLowerCase() === value.toLowerCase();
  }
  return current === value;
};

const compareScalar = (a: unknown, b: unknown): number => {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a);
  const sb = String(b);
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};
