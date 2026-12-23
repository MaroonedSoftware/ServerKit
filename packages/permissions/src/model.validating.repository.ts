import type { AuthorizationModel } from './dsl.js';
import type { RelationTuple } from './tuple.js';
import { PermissionsTupleRepository } from './tuples.repository.js';

/**
 * Wraps any {@link PermissionsTupleRepository} and validates tuples against an
 * {@link AuthorizationModel} before they are written.
 *
 * `RelationDef.subjects` is documented as a write-time contract, but nothing in
 * the package enforced it: {@link check} reads whatever the store returns, and no
 * shipped repository validated on the way in. A relation deliberately declared
 * without `user.*` was therefore still world-grantable by writing the tuple
 * directly. Wrap your repository in this to close that gap.
 *
 * The optional listings exist here exactly when the wrapped repository has them,
 * so checking for `listObjects` before calling it, as {@link lookupObjects} does,
 * works the same through the wrapper. TypeScript carries that over too: wrap a
 * repository typed as having `listObjects` and the wrapper has it.
 *
 * Reads pass straight through, so this is safe to put in front of a production
 * repository. It is a decorator rather than a change to
 * {@link PermissionsTupleRepository} so a repository stays constructible without
 * a model, which is what the fixtures and the `pdsl` runner need.
 *
 * @example
 * ```ts
 * const repo = new ModelValidatingTupleRepository(new PostgresTupleRepository(db), model);
 * await repo.write([parseTuple('document:readme.viewer@user:alice')]);
 * ```
 */
export class ModelValidatingTupleRepository<R extends PermissionsTupleRepository = PermissionsTupleRepository> extends PermissionsTupleRepository {
  /** The wrapped repository's `listSubjects`, or `undefined` when it has none. */
  readonly listSubjects: R['listSubjects'];
  /** The wrapped repository's `listObjects`, or `undefined` when it has none. */
  readonly listObjects: R['listObjects'];

  /**
   * @param inner - The repository that actually stores tuples.
   * @param model - Model whose relation subject declarations are enforced.
   */
  constructor(
    private readonly inner: R,
    private readonly model: AuthorizationModel,
  ) {
    super();
    this.listSubjects = inner.listSubjects?.bind(inner);
    this.listObjects = inner.listObjects?.bind(inner);
  }

  /**
   * Validate every tuple, then delegate. Nothing is written when any tuple
   * fails, so a batch is all-or-nothing with respect to validation.
   *
   * @throws {PermissionsError} `subject_not_allowed` when a tuple names a subject
   *   type its relation does not declare, or `unknown_namespace` /
   *   `unknown_relation` when the model does not define what the tuple names.
   */
  async write(tuples: RelationTuple[], createdBy?: string): Promise<void> {
    this.model.assertTuplesAllowed(tuples);
    await this.inner.write(tuples, createdBy);
  }

  /** Deletes are not validated: removing a tuple the model would reject is always safe. */
  async delete(tuples: RelationTuple[], deletedBy?: string): Promise<void> {
    await this.inner.delete(tuples, deletedBy);
  }

  async listByObjectRelation(namespace: string, objectId: string, relation: string): Promise<RelationTuple[]> {
    return this.inner.listByObjectRelation(namespace, objectId, relation);
  }

  async listObjectsRelatedBy(namespace: string, objectId: string, relation: string): Promise<Array<{ namespace: string; id: string }>> {
    return this.inner.listObjectsRelatedBy(namespace, objectId, relation);
  }
}
