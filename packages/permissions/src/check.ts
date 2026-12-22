import type { AuthorizationModel, UsersetExpr } from './dsl.js';
import type { PermissionsTupleRepository } from './tuples.repository.js';
import type { ObjectRef, SubjectRef } from './tuple.js';
import {
  ALLOW,
  type CheckFrame,
  CheckMemo,
  type CheckOutcome,
  DENY,
  UNKNOWN,
  both,
  either,
  parentDefines,
  stepKey,
  without,
} from './check.outcome.js';
import { readDirect, readParentEdges } from './check.reads.js';
import { type CheckOptions, DEFAULT_MAX_DEPTH, resolveMaxDepth, toCheckOptions } from './check.options.js';
import { type CheckMetrics, type CheckMetricsSink, newCheckMetrics, noopMetricsSink } from './check.metrics.js';

export type { CheckOptions } from './check.options.js';

interface CheckCtx {
  model: AuthorizationModel;
  repo: PermissionsTupleRepository;
  maxDepth: number;
  memo: CheckMemo; // per-request cache and cycle guard
  metrics: CheckMetrics;
}

/**
 * Evaluate whether `subject` satisfies `relationOrPermission` on `object`
 * under the given {@link AuthorizationModel}. Implements the Zanzibar Check
 * algorithm: walks userset rewrites, recurses through `tupleToUserset`
 * parents, and short-circuits on the first allow.
 *
 * Each call gets a fresh per-request memo and cycle guard. Recursion is
 * capped at {@link CheckOptions.maxDepth} (default 32). A branch that exceeds it grants
 * nothing, and an exclusion whose subtracted side exceeds it denies. Hitting the cap
 * sets {@link CheckMetrics.hitMaxDepth}. A resulting `false` is
 * indistinguishable from a genuine denial here; use {@link checkDetailed} when the difference matters.
 *
 * @param model - Validated authorization model.
 * @param repo - Storage backend for relation tuples.
 * @param object - Object the access question is about.
 * @param relationOrPermission - Relation or permission name on
 *   `object.namespace`.
 * @param subject - Subject whose access is being checked.
 * @param options - {@link CheckOptions}: `sink` for telemetry (defaults to
 *   {@link noopMetricsSink}) and `maxDepth`.
 * @returns `true` if access is granted, `false` otherwise.
 * @throws {PermissionsError} If `object.namespace` or `relationOrPermission` is
 *   not declared on the model. This is a modelling bug, not a denial — do not
 *   catch it and return a 403.
 * @throws {RangeError} If `options.maxDepth` is not a positive integer.
 */
export function check(
  model: AuthorizationModel,
  repo: PermissionsTupleRepository,
  object: ObjectRef,
  relationOrPermission: string,
  subject: SubjectRef,
  options?: CheckOptions,
): Promise<boolean>;
/** @deprecated Pass the sink as `{ sink }` in {@link CheckOptions}. */
export function check(
  model: AuthorizationModel,
  repo: PermissionsTupleRepository,
  object: ObjectRef,
  relationOrPermission: string,
  subject: SubjectRef,
  sink: CheckMetricsSink,
): Promise<boolean>;
export async function check(
  model: AuthorizationModel,
  repo: PermissionsTupleRepository,
  object: ObjectRef,
  relationOrPermission: string,
  subject: SubjectRef,
  options?: CheckOptions | CheckMetricsSink,
): Promise<boolean> {
  const { allowed } = await checkDetailed(model, repo, object, relationOrPermission, subject, toCheckOptions(options));
  return allowed;
}

/**
 * The outcome of a Check, with enough context to tell a real denial from one
 * the evaluator could not decide.
 */
export interface CheckResult {
  /** Whether access is granted. */
  allowed: boolean;
  /**
   * True when the evaluator hit its depth cap on some branch. With `allowed`
   * false it means "could not determine", not "denied" — a deep enough object
   * hierarchy produces this, and treating it as an ordinary denial hides a
   * modelling problem behind a 403. `allowed` is true only when another branch
   * granted access on its own; a branch cut short never grants, including as the
   * subtracted side of an exclusion.
   */
  maxDepthExceeded: boolean;
  /** Counters for this Check, the same record handed to the metrics sink. */
  metrics: CheckMetrics;
}

/**
 * Run a Check and return the full {@link CheckResult}.
 *
 * Same evaluation as {@link check}; use this when a caller needs to distinguish
 * a denial from a depth-capped inconclusive answer, or wants the per-call
 * counters without wiring a {@link CheckMetricsSink}.
 *
 * @param model - Validated authorization model.
 * @param repo - Storage backend for relation tuples.
 * @param object - Object the access question is about.
 * @param relationOrPermission - Relation or permission name on `object.namespace`.
 * @param subject - Subject whose access is being checked.
 * @param options - {@link CheckOptions}: `sink` and `maxDepth`.
 * @throws {PermissionsError} If `object.namespace` or `relationOrPermission` is
 *   not declared on the model.
 * @throws {RangeError} If `options.maxDepth` is not a positive integer.
 */
export function checkDetailed(
  model: AuthorizationModel,
  repo: PermissionsTupleRepository,
  object: ObjectRef,
  relationOrPermission: string,
  subject: SubjectRef,
  options?: CheckOptions,
): Promise<CheckResult>;
/** @deprecated Pass the sink as `{ sink }` in {@link CheckOptions}. */
export function checkDetailed(
  model: AuthorizationModel,
  repo: PermissionsTupleRepository,
  object: ObjectRef,
  relationOrPermission: string,
  subject: SubjectRef,
  sink: CheckMetricsSink,
): Promise<CheckResult>;
export async function checkDetailed(
  model: AuthorizationModel,
  repo: PermissionsTupleRepository,
  object: ObjectRef,
  relationOrPermission: string,
  subject: SubjectRef,
  options?: CheckOptions | CheckMetricsSink,
): Promise<CheckResult> {
  const { sink = noopMetricsSink, ...rest } = toCheckOptions(options);
  const ctx: CheckCtx = {
    model,
    repo,
    maxDepth: resolveMaxDepth(rest),
    memo: new CheckMemo(),
    metrics: newCheckMetrics(),
  };
  const start = performance.now();
  const { answer } = await checkInner(ctx, object, relationOrPermission, subject, 0);
  const allowed = answer === 'allow';
  ctx.metrics.durationMs = performance.now() - start;
  sink.record(ctx.metrics, {
    namespace: object.namespace,
    permission: relationOrPermission,
    allowed,
  });
  return { allowed, maxDepthExceeded: ctx.metrics.hitMaxDepth, metrics: ctx.metrics };
}

const checkInner = async (ctx: CheckCtx, object: ObjectRef, relOrPerm: string, subject: SubjectRef, depth: number): Promise<CheckOutcome> => {
  if (depth > ctx.metrics.maxDepth) ctx.metrics.maxDepth = depth;
  if (depth > ctx.maxDepth) {
    ctx.metrics.hitMaxDepth = true;
    return UNKNOWN;
  }

  const key = stepKey(object, relOrPerm, subject);
  const cached = ctx.memo.recall(key, depth);
  if (cached !== undefined) {
    ctx.metrics.cacheHits++;
    return cached;
  }
  const cycle = ctx.memo.cycle(key);
  if (cycle !== undefined) return cycle;

  const frame = ctx.memo.enter(key, depth);
  try {
    const expr = ctx.model.resolve(object.namespace, relOrPerm);
    return ctx.memo.leave(frame, await evaluate(ctx, object, relOrPerm, expr, subject, frame));
  } catch (error) {
    ctx.memo.abandon(frame);
    throw error;
  }
};

const evaluate = async (
  ctx: CheckCtx,
  object: ObjectRef,
  relation: string,
  expr: UsersetExpr,
  subject: SubjectRef,
  frame: CheckFrame,
): Promise<CheckOutcome> => {
  switch (expr.kind) {
    case 'direct':
      return hasDirectTuple(ctx, object, relation, subject, frame.depth);

    case 'computed':
      return checkInner(ctx, object, expr.relation, subject, frame.depth + 1);

    case 'tupleToUserset': {
      let outcome = DENY;
      for (const p of await readParents(ctx, object, expr.tupleRelation)) {
        if (!parentDefines(ctx.model, p, expr.computedRelation)) continue;
        outcome = either(outcome, await checkInner(ctx, p, expr.computedRelation, subject, frame.depth + 1));
        if (outcome.answer === 'allow') break;
      }
      return outcome;
    }

    case 'union': {
      let outcome = DENY;
      for (const c of expr.children) {
        outcome = either(outcome, await evaluate(ctx, object, relation, c, subject, frame));
        if (outcome.answer === 'allow') break;
      }
      return outcome;
    }

    case 'intersection': {
      let outcome = ALLOW;
      for (const c of expr.children) {
        outcome = both(outcome, await evaluate(ctx, object, relation, c, subject, frame));
        if (outcome.answer === 'deny') break;
      }
      return outcome;
    }

    case 'exclusion': {
      const base = await evaluate(ctx, object, relation, expr.base, subject, frame);
      if (base.answer === 'deny') return base;
      return without(base, await evaluate(ctx, object, relation, expr.subtract, subject, frame), frame.position);
    }
  }
};

const readParents = (ctx: CheckCtx, object: ObjectRef, tupleRelation: string): Promise<ObjectRef[]> =>
  readParentEdges(ctx.model, ctx.repo, object, tupleRelation, ctx.metrics);

const hasDirectTuple = async (ctx: CheckCtx, object: ObjectRef, relation: string, subject: SubjectRef, depth: number): Promise<CheckOutcome> => {
  const stored = await readDirect(ctx.model, ctx.repo, object, relation, ctx.metrics);

  let outcome = DENY;
  for (const t of stored) {
    // 1) exact match on a concrete subject
    if (subject.kind === 'concrete' && t.subject.kind === 'concrete' && t.subject.namespace === subject.namespace && t.subject.id === subject.id) {
      return ALLOW;
    }

    // 2) wildcard tuple grants any concrete subject of that namespace
    if (t.subject.kind === 'wildcard' && subject.kind === 'concrete' && t.subject.namespace === subject.namespace) {
      return ALLOW;
    }

    // 3) userset subject — recurse: does `subject` satisfy `t.subject.relation`
    // on the userset's object?
    if (t.subject.kind === 'userset') {
      const parentObj: ObjectRef = { namespace: t.subject.namespace, id: t.subject.id };
      outcome = either(outcome, await checkInner(ctx, parentObj, t.subject.relation, subject, depth + 1));
      if (outcome.answer === 'allow') return outcome;
    }
  }
  return outcome;
};

/**
 * Internal hook exposing module-private constants to tests. Not part of the
 * public API — use only for assertions about the Check evaluator's bounds.
 */
export const __testing = { MAX_DEPTH: DEFAULT_MAX_DEPTH };
