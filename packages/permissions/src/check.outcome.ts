// Internal: not re-exported from the barrel.
import { type AuthorizationModel } from './dsl.js';
import { IsPermissionsError } from './errors.js';
import { type ObjectRef, type SubjectRef, formatSubject } from './tuple.js';

/**
 * What evaluating one step established. `unknown` means the evaluator gave up
 * (depth cap, or an exclusion whose subtrahend depends on its own answer). It
 * grants nothing, and it is not a `deny`: negating a `deny` allows, negating an
 * `unknown` must not.
 */
export type CheckAnswer = 'allow' | 'deny' | 'unknown';

/**
 * An answer plus what it rests on. `low` is the stack position of the outermost
 * step still being evaluated whose answer was assumed to be `deny` by the cycle
 * guard, or `Infinity` when nothing was assumed.
 */
export interface CheckOutcome {
  answer: CheckAnswer;
  low: number;
}

export const ALLOW: CheckOutcome = { answer: 'allow', low: Infinity };
export const DENY: CheckOutcome = { answer: 'deny', low: Infinity };
export const UNKNOWN: CheckOutcome = { answer: 'unknown', low: Infinity };

/** Fold one more union branch in. An `allow` settles it; otherwise an `unknown` outranks a `deny`. */
export const either = (a: CheckOutcome, b: CheckOutcome): CheckOutcome => {
  if (a.answer === 'allow' || b.answer === 'allow') return ALLOW;
  return { answer: a.answer === 'unknown' || b.answer === 'unknown' ? 'unknown' : 'deny', low: Math.min(a.low, b.low) };
};

/** Fold one more intersection branch in. A `deny` settles it; otherwise an `unknown` outranks an `allow`. */
export const both = (a: CheckOutcome, b: CheckOutcome): CheckOutcome => {
  if (a.answer === 'deny') return a;
  if (b.answer === 'deny') return b;
  return { answer: a.answer === 'unknown' || b.answer === 'unknown' ? 'unknown' : 'allow', low: Math.min(a.low, b.low) };
};

/**
 * `base` minus `subtract`, evaluated by the step at stack `position`. Only a
 * `deny` that assumed nothing about this step or its ancestors may be negated.
 */
export const without = (base: CheckOutcome, subtract: CheckOutcome, position: number): CheckOutcome => {
  if (base.answer === 'deny') return base;
  if (subtract.answer === 'allow') return DENY;
  if (subtract.answer === 'unknown' || subtract.low <= position) return { answer: 'unknown', low: Math.min(base.low, subtract.low) };
  return base;
};

/** Identity of one step: does `subject` satisfy `relation` on `object`? */
export const stepKey = (object: ObjectRef, relation: string, subject: SubjectRef): string =>
  `${object.namespace}:${object.id}.${relation}@${formatSubject(subject)}`;

/**
 * Whether a `tupleToUserset` walk can continue through `parent`. A tuple
 * relation may mix subject namespaces, and only one of them has to define the
 * computed relation. An unknown namespace still throws.
 */
export const parentDefines = (model: AuthorizationModel, parent: ObjectRef, relation: string): boolean => {
  try {
    model.resolve(parent.namespace, relation);
    return true;
  } catch (error) {
    if (IsPermissionsError(error) && error.code === 'unknown_relation') return false;
    throw error;
  }
};

interface MemoEntry extends CheckOutcome {
  /** Depth the step was evaluated at. An `unknown` may resolve when reached at a shallower one. */
  depth: number;
}

/** Handle for one step under evaluation. */
export interface CheckFrame {
  key: string;
  depth: number;
  /** Position on the evaluation stack. */
  position: number;
  /** Length of the provisional log when the step began. */
  mark: number;
}

/**
 * Per-call memo and cycle guard.
 *
 * An answer that rests on the cycle guard's assumption is provisional: it holds
 * only while the assumed step is still being evaluated, and is wrong if that
 * step turns out to allow. Such answers are reused while they hold, then
 * settled or dropped when the assumed step finishes. Reusing them is what keeps
 * densely nested groups from costing exponential time.
 */
export class CheckMemo {
  /** One entry per step, so a later answer always replaces a weaker earlier one. A finite `low` marks it provisional. */
  private readonly entries = new Map<string, MemoEntry>();
  /** Keys of provisional entries in the order they were recorded. */
  private readonly log: string[] = [];
  private readonly visiting = new Map<string, number>();

  /** A reusable earlier answer for `key`, if there is one. */
  recall(key: string, depth: number): CheckOutcome | undefined {
    const entry = this.entries.get(key);
    if (!entry || (entry.answer === 'unknown' && depth < entry.depth)) return undefined;
    return { answer: entry.answer, low: entry.low };
  }

  /** The assumed `deny` when `key` is already being evaluated further up the stack. */
  cycle(key: string): CheckOutcome | undefined {
    const position = this.visiting.get(key);
    return position === undefined ? undefined : { answer: 'deny', low: position };
  }

  enter(key: string, depth: number): CheckFrame {
    const frame = { key, depth, position: this.visiting.size, mark: this.log.length };
    this.visiting.set(key, frame.position);
    return frame;
  }

  /** Forget a step whose evaluation threw. */
  abandon(frame: CheckFrame): void {
    this.visiting.delete(frame.key);
  }

  /** Record a finished step and return its outcome as seen by the step that asked. */
  leave(frame: CheckFrame, outcome: CheckOutcome): CheckOutcome {
    const { key, depth, position, mark } = frame;
    const { answer, low } = outcome;
    this.visiting.delete(key);

    const isProvisional = answer !== 'allow' && low < position;
    for (const inner of this.log.splice(mark)) {
      const entry = this.entries.get(inner);
      if (!entry || entry.low === Infinity) continue;
      // The entry may have assumed this step denies. It did not.
      if (answer === 'allow' || (answer === 'unknown' && entry.answer === 'deny')) {
        this.entries.delete(inner);
      } else if (isProvisional) {
        // Its assumption about this step now rests on what this step assumed.
        entry.low = Math.min(entry.low, low);
        this.log.push(inner);
      } else if (entry.low < position) {
        this.log.push(inner);
      } else {
        entry.low = Infinity;
      }
    }

    if (isProvisional) this.log.push(key);
    const entry: MemoEntry = { answer, low: isProvisional ? low : Infinity, depth };
    this.entries.set(key, entry);
    // A copy: the entry's `low` changes as enclosing steps finish.
    return { answer, low: entry.low };
  }
}
