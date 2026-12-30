// Internal: not re-exported from the barrel.
import { enterpriseUserSchema } from '../schemas/enterprise.user.schema.js';
import { groupSchema } from '../schemas/group.schema.js';
import type { ScimAttributeDefinition } from '../schemas/schema.types.js';
import { userSchema } from '../schemas/user.schema.js';

/** Attribute definitions in scope at one level of a resource, by lowercased name. `undefined` when no bundled schema describes it. */
export type AttributeScope = ReadonlyMap<string, ScimAttributeDefinition> | undefined;

const scopes = new WeakMap<ScimAttributeDefinition[], AttributeScope>();

const scopeOf = (definitions: ScimAttributeDefinition[] | undefined): AttributeScope => {
  if (!definitions) return undefined;
  let scope = scopes.get(definitions);
  if (!scope) {
    scope = new Map(definitions.map(definition => [definition.name.toLowerCase(), definition]));
    scopes.set(definitions, scope);
  }
  return scope;
};

const base = { multiValued: false, description: '', required: false, mutability: 'readWrite', returned: 'default', uniqueness: 'none' } as const;

/** Standard attributes (RFC 7643 §3.1, §4.1.2) that the condensed `/Schemas` documents leave out. */
const unlisted: ScimAttributeDefinition[] = [
  { ...base, name: 'id', type: 'string', caseExact: true },
  { ...base, name: 'externalId', type: 'string', caseExact: true },
  ...['ims', 'photos', 'addresses', 'entitlements', 'roles', 'x509Certificates'].map((name): ScimAttributeDefinition => ({
    ...base,
    name,
    type: 'complex',
    multiValued: true,
    subAttributes: userSchema.attributes.find(a => a.name === 'emails')?.subAttributes,
  })),
];

/** The attributes of a user or a group. The two schemas agree wherever they share a name. */
export const coreScope: AttributeScope = scopeOf([...unlisted, ...groupSchema.attributes, ...userSchema.attributes]);

/** The attributes of an extension object, when this package ships its schema. */
export const extensionScope = (urn: string): AttributeScope =>
  urn.toLowerCase() === enterpriseUserSchema.id.toLowerCase() ? scopeOf(enterpriseUserSchema.attributes) : undefined;

/** The sub-attributes of `definition`. */
export const subScope = (definition: ScimAttributeDefinition | undefined): AttributeScope => scopeOf(definition?.subAttributes);

const CORE_URN = /^urn:ietf:params:scim:schemas:core:2\.0:(?:User|Group)$/i;
/** The version segment of a schema URN, as in `2.0`. */
const VERSION = /^\d+(?:\.\d+)*$/;

/** A path split into the schema extension it addresses, if any, and the attribute path below it. */
export interface QualifiedPath {
  /** Resource key of the extension object. Absent for core attributes. */
  extension?: string;
  attributePath: string;
}

/**
 * Split `urn:…:<version>:<Resource>`, optionally followed by `:<attribute path>`,
 * after the resource. The version is why a URN cannot be split on `.`.
 *
 * Walks the `:` segments once instead of matching the whole path with one regular
 * expression, which backtracks quadratically over a path full of version-like segments.
 */
const splitVersionedUrn = (path: string): { urn: string; attributePath: string } | undefined => {
  // The first segment after `urn:` is the namespace, so the version is looked for after it.
  let start = path.indexOf(':', 'urn:'.length);
  while (start !== -1) {
    const end = path.indexOf(':', start + 1);
    if (end === -1) return undefined;
    if (VERSION.test(path.slice(start + 1, end))) {
      const next = path.indexOf(':', end + 1);
      const boundary = next === -1 ? path.length : next;
      if (/^[^.[\]]+$/.test(path.slice(end + 1, boundary))) {
        return { urn: path.slice(0, boundary), attributePath: path.slice(boundary + 1) };
      }
    }
    start = end;
  }
  return undefined;
};

/**
 * Take the schema URN off an attribute path. A core URN addresses the resource
 * itself; any other addresses the extension object stored under it.
 */
export const splitSchemaUrn = (path: string): QualifiedPath => {
  if (!/^urn:/i.test(path)) return { attributePath: path };

  const boundary = path.lastIndexOf(':');
  const { urn, attributePath } = splitVersionedUrn(path) ?? { urn: path.slice(0, boundary), attributePath: path.slice(boundary + 1) };

  if (CORE_URN.test(urn)) return { attributePath };
  const extension = urn.toLowerCase() === enterpriseUserSchema.id.toLowerCase() ? enterpriseUserSchema.id : urn;
  return { extension, attributePath };
};
