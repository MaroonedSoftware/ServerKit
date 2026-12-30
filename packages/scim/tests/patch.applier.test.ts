import { describe, expect, it } from 'vitest';
import { applyScimPatch } from '../src/patch/patch.applier.js';
import { splitSchemaUrn } from '../src/patch/patch.attributes.js';

describe('applyScimPatch', () => {
  describe('add', () => {
    it('sets a missing top-level attribute', () => {
      const out = applyScimPatch({ id: '1' }, [{ op: 'add', path: 'displayName', value: 'Bob' }]);
      expect(out).toEqual({ id: '1', displayName: 'Bob' });
    });

    it('appends to a multi-valued attribute', () => {
      const out = applyScimPatch({ emails: [{ value: 'a@example.com' }] }, [{ op: 'add', path: 'emails', value: [{ value: 'b@example.com' }] }]);
      expect(out.emails).toEqual([{ value: 'a@example.com' }, { value: 'b@example.com' }]);
    });

    it('shallow-merges sub-attributes via dotted path', () => {
      const out = applyScimPatch({ name: { givenName: 'Bob' } }, [{ op: 'add', path: 'name.familyName', value: 'Builder' }]);
      expect(out.name).toEqual({ givenName: 'Bob', familyName: 'Builder' });
    });

    it('pathless add deep-merges nested objects', () => {
      const out = applyScimPatch({ name: { givenName: 'Bob' }, displayName: 'Bob' }, [
        { op: 'add', value: { name: { familyName: 'Builder' }, active: true } },
      ]);
      expect(out).toEqual({
        name: { givenName: 'Bob', familyName: 'Builder' },
        displayName: 'Bob',
        active: true,
      });
    });
  });

  describe('replace', () => {
    it('overwrites a top-level attribute', () => {
      const out = applyScimPatch({ active: true }, [{ op: 'replace', path: 'active', value: false }]);
      expect(out.active).toBe(false);
    });

    it('overwrites a sub-attribute via dotted path', () => {
      const out = applyScimPatch({ name: { givenName: 'Bob', familyName: 'Builder' } }, [{ op: 'replace', path: 'name.givenName', value: 'Robert' }]);
      expect(out.name).toEqual({ givenName: 'Robert', familyName: 'Builder' });
    });

    it('replaces a matched value-path item', () => {
      const out = applyScimPatch(
        {
          emails: [
            { value: 'old@example.com', type: 'work' },
            { value: 'home@example.com', type: 'home' },
          ],
        },
        [{ op: 'replace', path: 'emails[type eq "work"].value', value: 'new@example.com' }],
      );
      expect(out.emails).toEqual([
        { value: 'new@example.com', type: 'work' },
        { value: 'home@example.com', type: 'home' },
      ]);
    });

    it('pathless replace shallow-merges into the resource', () => {
      const out = applyScimPatch({ a: 1, b: 2 }, [{ op: 'Replace', value: { b: 20, c: 3 } }]);
      expect(out).toEqual({ a: 1, b: 20, c: 3 });
    });
  });

  describe('remove', () => {
    it('drops a top-level attribute', () => {
      const out = applyScimPatch({ a: 1, b: 2 }, [{ op: 'remove', path: 'a' }]);
      expect(out).toEqual({ b: 2 });
    });

    it('removes a matched value-path item', () => {
      const out = applyScimPatch(
        {
          emails: [
            { value: 'work@x.com', type: 'work' },
            { value: 'home@x.com', type: 'home' },
          ],
        },
        [{ op: 'remove', path: 'emails[type eq "home"]' }],
      );
      expect(out.emails).toEqual([{ value: 'work@x.com', type: 'work' }]);
    });

    it('throws noTarget if no items match', () => {
      try {
        applyScimPatch({ emails: [{ value: 'work@x.com', type: 'work' }] }, [{ op: 'remove', path: 'emails[type eq "home"]' }]);
        expect.fail('expected throw');
      } catch (error) {
        expect(error).toMatchObject({
          statusCode: 400,
          scimType: 'noTarget',
          details: { message: expect.stringMatching(/No items matched/) },
        });
      }
    });

    it('throws noTarget without a path', () => {
      try {
        applyScimPatch({ a: 1 }, [{ op: 'remove' }]);
        expect.fail('expected throw');
      } catch (error) {
        expect(error).toMatchObject({
          statusCode: 400,
          scimType: 'noTarget',
          details: { message: expect.stringMatching(/requires a path/) },
        });
      }
    });
  });

  it('does not mutate the input', () => {
    const input = { name: { givenName: 'Bob' }, emails: [{ value: 'x' }] };
    applyScimPatch(input, [{ op: 'add', path: 'name.familyName', value: 'Builder' }]);
    expect(input).toEqual({ name: { givenName: 'Bob' }, emails: [{ value: 'x' }] });
  });

  it('rejects unknown op kinds', () => {
    try {
      applyScimPatch({}, [{ op: 'unknown' as 'add' }]);
      expect.fail('expected throw');
    } catch (error) {
      expect(error).toMatchObject({
        statusCode: 400,
        scimType: 'invalidSyntax',
        details: { message: expect.stringMatching(/Unknown PATCH op/) },
      });
    }
  });

  describe('prototype safety', () => {
    it('does not reparent the resource on a pathless add carrying __proto__', () => {
      const resource: Record<string, unknown> = { userName: 'bjensen' };
      const payload = JSON.parse('{"__proto__": {"polluted": true}}') as Record<string, unknown>;

      const out = applyScimPatch(resource, [{ op: 'add', value: payload }]);

      expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
      expect((out as { polluted?: unknown }).polluted).toBeUndefined();
      expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    });

    it('leaves Object.prototype alone for a nested __proto__ merge', () => {
      const resource: Record<string, unknown> = { name: { givenName: 'Barbara' } };
      const payload = JSON.parse('{"name": {"__proto__": {"polluted": true}}}') as Record<string, unknown>;

      applyScimPatch(resource, [{ op: 'add', value: payload }]);

      expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    });

    it('still merges ordinary attributes alongside a __proto__ key', () => {
      const resource: Record<string, unknown> = { userName: 'bjensen' };
      const payload = JSON.parse('{"__proto__": {"polluted": true}, "displayName": "Barbara"}') as Record<string, unknown>;

      const out = applyScimPatch(resource, [{ op: 'add', value: payload }]);

      expect((out as { displayName?: string }).displayName).toBe('Barbara');
      expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    });
  });

  describe('remove with a value', () => {
    const group = () => ({ displayName: 'g', members: [{ value: '1' }, { value: '2', display: 'Two' }, { value: '3' }] });

    it('removes only the listed members, as Entra ID sends them', () => {
      const out = applyScimPatch(group(), [{ op: 'Remove', path: 'members', value: [{ value: '2' }] }]);
      expect(out).toEqual({ displayName: 'g', members: [{ value: '1' }, { value: '3' }] });
    });

    it.each([
      ['several', [{ value: '1' }, { value: '3' }], ['2']],
      ['a single object', { value: '1' }, ['2', '3']],
      ['bare ids', ['1', '2'], ['3']],
      ['an unlisted display alongside the id', [{ value: '1', display: 'Someone' }], ['2', '3']],
      ['no value but another attribute', [{ display: 'Two' }], ['1', '3']],
      ['a member the group does not have', [{ value: '9' }], ['1', '2', '3']],
      ['nothing', [], ['1', '2', '3']],
      ['an empty object', [{}], ['1', '2', '3']],
    ])('handles %s', (_name, value, remaining) => {
      const out = applyScimPatch(group(), [{ op: 'remove', path: 'members', value }]);
      expect(out.members.map(m => m.value)).toEqual(remaining);
    });

    it('still clears the attribute without a value', () => {
      expect(applyScimPatch(group(), [{ op: 'remove', path: 'members' }])).toEqual({ displayName: 'g' });
    });
  });

  describe('schema URNs', () => {
    const enterprise = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
    const user = () => ({ userName: 'a', [enterprise]: { department: 'old', manager: { value: 'm1' } } });

    it('replaces an extension attribute', () => {
      const out = applyScimPatch(user(), [{ op: 'replace', path: `${enterprise}:department`, value: 'new' }]);
      expect(out).toEqual({ userName: 'a', [enterprise]: { department: 'new', manager: { value: 'm1' } } });
    });

    it('reaches a sub-attribute, whatever the case', () => {
      const out = applyScimPatch(user(), [{ op: 'replace', path: `${enterprise.toUpperCase()}:Manager.Value`, value: 'm2' }]);
      expect(out[enterprise]).toEqual({ department: 'old', manager: { value: 'm2' } });
    });

    it('creates the extension when it is missing', () => {
      expect(applyScimPatch({ userName: 'a' }, [{ op: 'add', path: `${enterprise}:department`, value: 'new' }])).toEqual({
        userName: 'a',
        [enterprise]: { department: 'new' },
      });
    });

    it('removes one attribute, or the whole extension', () => {
      expect(applyScimPatch(user(), [{ op: 'remove', path: `${enterprise}:department` }])[enterprise]).toEqual({ manager: { value: 'm1' } });
      expect(applyScimPatch(user(), [{ op: 'remove', path: enterprise }])).toEqual({ userName: 'a' });
    });

    it('treats a core URN as the resource itself', () => {
      const path = 'urn:ietf:params:scim:schemas:core:2.0:User:name.familyName';
      expect(applyScimPatch({ name: { givenName: 'B' } }, [{ op: 'replace', path, value: 'C' }])).toEqual({
        name: { givenName: 'B', familyName: 'C' },
      });
    });

    it('keeps the filter on a qualified path', () => {
      const path = 'urn:ietf:params:scim:schemas:core:2.0:User:emails[type eq "work"].value';
      expect(applyScimPatch({ emails: [{ type: 'work', value: 'o@x' }] }, [{ op: 'replace', path, value: 'n@x' }])).toEqual({
        emails: [{ type: 'work', value: 'n@x' }],
      });
    });

    it('handles an extension it has no schema for', () => {
      const custom = 'urn:acme:params:scim:schemas:extension:hr:1.0:User';
      expect(applyScimPatch({}, [{ op: 'add', path: `${custom}:Badge`, value: 7 }])).toEqual({ [custom]: { Badge: 7 } });
    });

    it('reads paths used as the keys of a pathless operation', () => {
      const out = applyScimPatch({ ...user(), name: { givenName: 'B' } }, [
        { op: 'replace', value: { [`${enterprise}:department`]: 'new', 'name.familyName': 'C', displayName: 'D' } },
      ]);
      expect(out).toEqual({
        userName: 'a',
        displayName: 'D',
        name: { givenName: 'B', familyName: 'C' },
        [enterprise]: { department: 'new', manager: { value: 'm1' } },
      });
    });
  });

  describe('splitSchemaUrn', () => {
    it.each([
      ['userName', { attributePath: 'userName' }],
      ['urn:ietf:params:scim:schemas:core:2.0:User', { attributePath: '' }],
      ['URN:IETF:params:scim:schemas:core:2.0:Group:members', { attributePath: 'members' }],
      ['urn:acme:hr:1.0:User', { extension: 'urn:acme:hr:1.0:User', attributePath: '' }],
      ['urn:acme:hr:1.0:User:a.b', { extension: 'urn:acme:hr:1.0:User', attributePath: 'a.b' }],
      ['urn:acme:hr:1:User:a:b', { extension: 'urn:acme:hr:1:User', attributePath: 'a:b' }],
      // The first version followed by a resource name wins.
      ['urn:acme:2.0:3.0:User:a', { extension: 'urn:acme:2.0:3.0:User', attributePath: 'a' }],
      ['urn:acme:1:2:User:a', { extension: 'urn:acme:1:2', attributePath: 'User:a' }],
      // The namespace is never the version, and without a version the last colon decides.
      ['urn:1:User:a', { extension: 'urn:1:User', attributePath: 'a' }],
      ['urn:acme:hr:badge', { extension: 'urn:acme:hr', attributePath: 'badge' }],
      ['urn:acme:hr:2.0', { extension: 'urn:acme:hr', attributePath: '2.0' }],
    ])('splits %s', (path, expected) => {
      expect(splitSchemaUrn(path)).toEqual(expected);
    });
  });

  describe('attribute names and values', () => {
    it.each([
      ['path', { op: 'Replace', path: 'Active', value: false }],
      ['string value', { op: 'Replace', path: 'active', value: 'False' }],
      ['pathless key', { op: 'replace', value: { ACTIVE: 'false' } }],
      ['core URN', { op: 'replace', path: 'urn:ietf:params:scim:schemas:core:2.0:User:Active', value: 'False' }],
    ] as const)('deactivates a user through a differently cased %s', (_name, op) => {
      expect(applyScimPatch({ active: true }, [op])).toEqual({ active: false });
    });

    it('stores a new attribute under its schema name', () => {
      expect(applyScimPatch({}, [{ op: 'add', path: 'DisplayName', value: 'B' }])).toEqual({ displayName: 'B' });
    });

    it('leaves an attribute no schema describes as sent', () => {
      expect(applyScimPatch({ custom: 1 }, [{ op: 'add', path: 'Custom', value: 'True' }])).toEqual({ custom: 1, Custom: 'True' });
    });

    it('matches filter strings by the caseExact rule of the attribute', () => {
      const emails = [{ type: 'Work', value: 'o@x' }];
      expect(applyScimPatch({ emails }, [{ op: 'replace', path: 'emails[Type eq "work"].value', value: 'n@x' }]).emails).toEqual([
        { type: 'Work', value: 'n@x' },
      ]);
      const members = [{ value: 'aB' }, { value: 'Ab' }];
      expect(applyScimPatch({ members }, [{ op: 'remove', path: 'members[value eq "aB"]' }]).members).toEqual([{ value: 'Ab' }]);
    });

    it('reads "True" as a boolean inside an element', () => {
      const out = applyScimPatch({ emails: [] as unknown[] }, [{ op: 'add', path: 'emails', value: [{ value: 'a@x', primary: 'True' }] }]);
      expect(out.emails).toEqual([{ value: 'a@x', primary: true }]);
    });
  });

  describe('value paths that match nothing, or one sub-attribute', () => {
    const path = 'emails[type eq "work"].value';

    it.each([
      ['no collection', {}, []],
      ['no matching element', { emails: [{ type: 'home', value: 'h@x' }] }, [{ type: 'home', value: 'h@x' }]],
    ])('add with %s creates the element the filter describes', (_name, resource, before) => {
      const once = applyScimPatch(resource as Record<string, unknown>, [{ op: 'add', path, value: 'a@x' }]);
      expect(once.emails).toEqual([...before, { type: 'work', value: 'a@x' }]);
      // A repeated sync finds that element rather than adding another.
      expect(applyScimPatch(once, [{ op: 'add', path, value: 'b@x' }]).emails).toEqual([...before, { type: 'work', value: 'b@x' }]);
    });

    it('add sets the sub-attribute it names', () => {
      const out = applyScimPatch({} as Record<string, unknown>, [{ op: 'add', path: 'emails[type eq "work"].display', value: 'Work' }]);
      expect(out.emails).toEqual([{ type: 'work', display: 'Work' }]);
    });

    it('remove drops only the sub-attribute it names', () => {
      const out = applyScimPatch({ emails: [{ type: 'work', value: 'a@x', display: 'Work' }] }, [
        { op: 'remove', path: 'emails[type eq "work"].display' },
      ]);
      expect(out.emails).toEqual([{ type: 'work', value: 'a@x' }]);
    });
  });

  describe('hostile input', () => {
    const invalid = (ops: unknown[], scimType: string) => {
      expect(() => applyScimPatch({}, ops as never)).toThrow(expect.objectContaining({ statusCode: 400, scimType }));
    };

    it.each([
      ['dots', 'a.'.repeat(500_000)],
      ['bare dots', '.'.repeat(1_000_000)],
      ['a dotted extension path', `urn:x:2.0:User:${'a.'.repeat(500_000)}`],
      ['dots before a filter', `${'a.'.repeat(500_000)}b[type eq "x"]`],
    ])('rejects a megabyte of %s promptly', (_name, path) => {
      const started = performance.now();
      invalid([{ op: 'add', path, value: 1 }], 'invalidPath');
      expect(performance.now() - started).toBeLessThan(1000);
    });

    // 100 KB of this took over 30 seconds when one regular expression matched the whole URN.
    const backtracking = `urn:${'1:'.repeat(50_000)}\nx`;

    it.each([
      ['a path', { op: 'add', path: backtracking, value: 1 }],
      ['a pathless key', { op: 'add', value: { [backtracking]: 1 } }],
    ])('rejects a URN of version-like segments as %s promptly', (_name, op) => {
      const started = performance.now();
      invalid([op], 'invalidPath');
      expect(performance.now() - started).toBeLessThan(1000);
    });

    it('accepts a path or key of 512 characters and rejects one more', () => {
      const longest = 'a'.repeat(512);
      expect(applyScimPatch({}, [{ op: 'add', path: longest, value: 1 }])).toEqual({ [longest]: 1 });
      expect(applyScimPatch({}, [{ op: 'add', value: { [longest]: 1 } }])).toEqual({ [longest]: 1 });
      invalid([{ op: 'add', path: `${longest}a`, value: 1 }], 'invalidPath');
      invalid([{ op: 'add', value: { [`${longest}a`]: 1 } }], 'invalidPath');
      invalid([{ op: 'remove', path: `members[value eq "${longest}"]` }], 'invalidPath');
    });

    // Called directly, since the applier refuses paths this long before splitting them.
    it.each([
      ['version-like segments', backtracking],
      ['repeated colons', `urn:${':'.repeat(100_000)}`],
      ['repeated versions', `urn:${':2.0'.repeat(25_000)}`],
      ['one long version', `urn:x:${'1'.repeat(100_000)}!`],
    ])('splits a long URN of %s in linear time', (_name, path) => {
      const started = performance.now();
      splitSchemaUrn(path);
      expect(performance.now() - started).toBeLessThan(1000);
    });

    it('applies tens of thousands of operations promptly', () => {
      const ops = Array.from({ length: 25_000 }, (_, i) => ({ op: 'add' as const, path: `k${i}`, value: i }));
      const started = performance.now();
      expect(Object.keys(applyScimPatch({}, ops))).toHaveLength(25_000);
      expect(performance.now() - started).toBeLessThan(2000);
    });

    it('rejects malformed operations with a 400', () => {
      invalid([null], 'invalidSyntax');
      invalid([{ op: 'add', path: 5, value: 1 }], 'invalidPath');
      invalid([{ op: 'add', path: 'emails[type eq "x"].a.b', value: 1 }], 'invalidPath');
    });
  });

  it('does not mutate the operations', () => {
    const ops = [
      { op: 'add' as const, path: 'emails', value: [{ value: 'a@x' }] },
      { op: 'add' as const, path: 'emails', value: { value: 'b@x', primary: 'True' } },
      { op: 'replace' as const, path: 'emails[value eq "a@x"].value', value: 'c@x' },
    ];
    const before = structuredClone(ops);
    applyScimPatch({}, ops);
    expect(ops).toEqual(before);
  });

  it('applies multiple ops in order', () => {
    const out = applyScimPatch({ active: true }, [
      { op: 'add', path: 'displayName', value: 'Bob' },
      { op: 'replace', path: 'active', value: false },
      { op: 'remove', path: 'displayName' },
    ]);
    expect(out).toEqual({ active: false });
  });
});
