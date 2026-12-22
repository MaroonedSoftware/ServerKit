import { describe, expect, it } from 'vitest';
import { AuthorizationModel, computed, defineNamespace, exclusion, intersection, tupleToUserset, union } from '../src/dsl.js';
import { InMemoryTupleRepository } from '../src/in.memory.repository.js';
import { check, checkDetailed } from '../src/check.js';
import { explain, formatTrace } from '../src/explain.js';
import { type SubjectRef, parseTuple } from '../src/tuple.js';

const alice: SubjectRef = { kind: 'concrete', namespace: 'user', id: 'alice' };
const doc = { namespace: 'doc', id: '1' };

// Tuples below also use `group.active` and `doc.view` as subjects. Models cannot declare a permission
// there, but the evaluator trusts the store, so stored ones are followed.
const model = new AuthorizationModel([
  defineNamespace('user', { relations: {}, permissions: {} }),
  defineNamespace('group', {
    relations: { member: { subjects: ['user', 'group.member'] }, suspended: { subjects: ['user'] } },
    permissions: { active: exclusion(computed('member'), computed('suspended')) },
  }),
  defineNamespace('doc', {
    relations: {
      viewer: { subjects: ['user', 'group.member'] },
      banned: { subjects: ['user', 'group.member'] },
    },
    permissions: {
      view: exclusion(computed('viewer'), computed('banned')),
      both: intersection(computed('viewer'), computed('banned')),
      any: union(computed('viewer'), computed('banned')),
    },
  }),
]);

const repoOf = (...tuples: string[]) => new InMemoryTupleRepository(tuples.map(parseTuple));

/** Every answer must agree between the two evaluators. */
const decide = async (repo: InMemoryTupleRepository, permission: string, maxDepth?: number, on = model, object = doc) => {
  const result = await checkDetailed(on, repo, object, permission, alice, { maxDepth });
  const traced = await explain(on, repo, object, permission, alice, { maxDepth });
  expect(traced.allowed).toBe(result.allowed);
  return result;
};

/** `doc:1.banned` reaches alice through `length` nested groups. */
const nestedBan = (length: number) => [
  'doc:1.viewer@user:alice',
  'doc:1.banned@group:g0.member',
  ...Array.from({ length }, (_, i) => `group:g${i}.member@group:g${i + 1}.member`),
  `group:g${length}.member@user:alice`,
];

describe('groups that contain each other', () => {
  const repo = repoOf(
    'doc:1.viewer@group:a.member',
    'doc:1.banned@group:b.member',
    'group:a.member@group:b.member',
    'group:b.member@group:a.member',
    'group:a.member@user:alice',
  );

  it('does not let a ban through the cycle go unseen', async () => {
    expect(await check(model, repo, doc, 'viewer', alice)).toBe(true);
    expect(await check(model, repo, doc, 'banned', alice)).toBe(true);
    expect((await decide(repo, 'view')).allowed).toBe(false);
  });

  it('does not deny an intersection both of whose sides hold', async () => {
    expect((await decide(repo, 'both')).allowed).toBe(true);
  });

  it('still allows a viewer when the banned groups form a cycle without them', async () => {
    const other = repoOf(
      'doc:1.viewer@user:alice',
      'doc:1.banned@group:a.member',
      'group:a.member@group:b.member',
      'group:b.member@group:a.member',
      'group:b.member@user:mallory',
    );
    expect(await decide(other, 'view')).toMatchObject({ allowed: true, maxDepthExceeded: false });
  });

  it('answers in polynomial time when every group contains every other', async () => {
    const ids = Array.from({ length: 24 }, (_, i) => `g${i}`);
    const tuples = ids.flatMap(a => ids.filter(b => b !== a).map(b => `group:${a}.member@group:${b}.member`));
    const dense = repoOf('doc:1.viewer@user:alice', 'doc:1.banned@group:g0.member', ...tuples);
    const result = await decide(dense, 'view');
    expect(result.allowed).toBe(true);
    // One read per group plus the document's own two relations.
    expect(result.metrics.tupleReads).toBeLessThanOrEqual(ids.length + 2);
    // Under a cap the answer is undecided, and must not cost every path either.
    const capped = await decide(dense, 'view', 10);
    expect(capped).toMatchObject({ allowed: false, maxDepthExceeded: true });
    expect(capped.metrics.tupleReads).toBeLessThan(1000);
  });
});

describe('exclusion at the depth cap', () => {
  it('denies when the ban lies deeper than the cap', async () => {
    const repo = repoOf(...nestedBan(40));
    expect(await decide(repo, 'view')).toMatchObject({ allowed: false, maxDepthExceeded: true });
    expect(await decide(repo, 'view', 128)).toMatchObject({ allowed: false, maxDepthExceeded: false });
  });

  it('allows when the cap is high enough to prove there is no ban', async () => {
    const repo = repoOf(...nestedBan(40).slice(0, -1));
    expect((await decide(repo, 'view')).allowed).toBe(false);
    expect((await decide(repo, 'view', 128)).allowed).toBe(true);
  });

  it('lets another branch grant on its own', async () => {
    const repo = repoOf(...nestedBan(40).slice(1), 'doc:1.viewer@user:alice');
    expect(await decide(repo, 'any')).toMatchObject({ allowed: true });
  });

  it('re-evaluates a capped step reached again at a shallower depth', async () => {
    // viewer reaches g0 only past the cap; banned reaches it directly.
    const repo = repoOf(
      'doc:1.viewer@group:x.member',
      'group:x.member@group:g0.member',
      'group:g0.member@group:y.member',
      'group:y.member@user:alice',
      'doc:1.banned@group:g0.member',
    );
    expect((await decide(repo, 'view', 3)).allowed).toBe(false);
    expect((await decide(repo, 'any', 3)).allowed).toBe(true);
  });

  it('says so in the trace', async () => {
    const { trace } = await explain(model, repoOf(...nestedBan(40)), doc, 'view', alice);
    expect(trace).toMatchObject({ kind: 'exclusion', allowed: false, inconclusive: true });
    expect(formatTrace(trace)).toContain('subtract undecided, denied');
  });
});

describe('an exclusion that depends on itself', () => {
  it('denies instead of trusting its own provisional answer', async () => {
    const paradox = new AuthorizationModel([
      defineNamespace('user', { relations: {}, permissions: {} }),
      defineNamespace('doc', {
        relations: { viewer: { subjects: ['user'] }, banned: { subjects: ['user'] } },
        permissions: { view: exclusion(computed('viewer'), computed('banned')) },
      }),
    ]);
    const repo = repoOf('doc:1.viewer@user:alice', 'doc:1.banned@doc:1.view');
    expect((await decide(repo, 'view', undefined, paradox)).allowed).toBe(false);
  });
});

describe('a parent whose namespace lacks the computed relation', () => {
  const mixed = new AuthorizationModel([
    defineNamespace('user', { relations: {}, permissions: {} }),
    defineNamespace('org', { relations: { admin: { subjects: ['user'] } }, permissions: {} }),
    defineNamespace('doc', {
      relations: { owner: { subjects: ['user', 'org'] } },
      permissions: { edit: union(tupleToUserset('owner', 'admin'), computed('owner')) },
    }),
  ]);

  it('is skipped', async () => {
    expect((await decide(repoOf('doc:1.owner@user:alice'), 'edit', undefined, mixed)).allowed).toBe(true);
    expect((await decide(repoOf('doc:1.owner@user:bob', 'doc:1.owner@org:o', 'org:o.admin@user:alice'), 'edit', undefined, mixed)).allowed).toBe(
      true,
    );
    expect((await decide(repoOf('doc:1.owner@user:bob'), 'edit', undefined, mixed)).allowed).toBe(false);
  });

  it('still throws for a namespace the model does not declare', async () => {
    await expect(check(mixed, repoOf('doc:1.owner@team:t'), doc, 'edit', alice)).rejects.toMatchObject({ code: 'unknown_namespace' });
  });
});

describe('random group graphs', () => {
  // Deterministic, so a failure reproduces.
  const random = (seed: number) => () => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  it('agree with a plain fixpoint evaluation', async () => {
    for (let seed = 1; seed <= 400; seed++) {
      const next = random(seed);
      const ids = Array.from({ length: 2 + Math.floor(next() * 5) }, (_, i) => `g${i}`);
      const sets = ids.flatMap(id => [`group:${id}.member`, `group:${id}.active`]);
      const tuples: string[] = [];
      for (const id of ids) {
        for (const set of sets) if (next() < 0.2) tuples.push(`group:${id}.member@${set}`);
        if (next() < 0.2) tuples.push(`group:${id}.member@user:alice`);
        if (next() < 0.3) tuples.push(`group:${id}.suspended@user:alice`);
      }
      for (const relation of ['viewer', 'banned']) {
        for (const set of sets) if (next() < 0.25) tuples.push(`doc:1.${relation}@${set}`);
      }

      // `suspended` never depends on `member`, so growing this set to a fixpoint is exact.
      const holds = new Set<string>();
      for (let size = -1; size !== holds.size;) {
        size = holds.size;
        for (const tuple of tuples) {
          const [target, subject] = tuple.split('@') as [string, string];
          if (subject === 'user:alice' || holds.has(subject)) holds.add(target);
        }
        for (const id of ids) {
          if (holds.has(`group:${id}.member`) && !tuples.includes(`group:${id}.suspended@user:alice`)) holds.add(`group:${id}.active`);
        }
      }
      const viewer = holds.has('doc:1.viewer');
      const banned = holds.has('doc:1.banned');

      const repo = repoOf(...tuples);
      const answers = {
        view: (await decide(repo, 'view', 64)).allowed,
        both: (await decide(repo, 'both', 64)).allowed,
        any: (await decide(repo, 'any', 64)).allowed,
      };
      expect(answers, `seed ${seed}: ${tuples.join(' ')}`).toEqual({ view: viewer && !banned, both: viewer && banned, any: viewer || banned });

      // A low cap may lose access, never grant it.
      for (const maxDepth of [1, 2, 3, 4]) {
        if ((await decide(repo, 'view', maxDepth)).allowed) expect(answers.view, `seed ${seed} at depth ${maxDepth}`).toBe(true);
      }
    }
  });
});
