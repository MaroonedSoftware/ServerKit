import { DateTime, Duration } from 'luxon';
import { aggregateOf, MetricAggregate, mergeAggregates } from './metric.aggregate.js';
import { MetricBucket, minuteOf } from './metric.bucket.js';
import { labelsKey, MetricLabels } from './metric.labels.js';

/**
 * Thrown when a body is not an OTLP metrics export at all. A body that is one but carries parts this
 * receiver cannot use is not an error; those parts are counted in {@link OtlpReceiveResult}.
 */
export class OtlpPayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OtlpPayloadError';
  }
}

/**
 * How an {@link OtlpMetricsReceiver} bounds what it keeps.
 */
export interface OtlpMetricsReceiverOptions {
  /** Distinct label sets kept per metric name. Further series are dropped. Defaults to 50. */
  maxSeriesPerName?: number;
  /** Distinct metric names kept. Further names are dropped. Defaults to 500. */
  maxNames?: number;
  /** Longest metric name kept, in characters. A longer one is dropped. Defaults to 255, OpenTelemetry's own limit. */
  maxNameLength?: number;
  /** Longest label set kept, in characters of its {@link labelsKey}. A longer one is dropped. Defaults to 2048. */
  maxLabelsLength?: number;
  /** How far before now a point may be. An older one is dropped. Defaults to 1 day. */
  maxAge?: Duration;
  /** How far after now a point may be, for a sender whose clock runs fast. A later one is dropped. Defaults to 1 hour. */
  maxAhead?: Duration;
  /**
   * How long a series may go without a point before it gives up its place under the caps, and its
   * cumulative baseline with it. Defaults to 1 day.
   */
  idleAfter?: Duration;
}

/**
 * What one {@link OtlpMetricsReceiver.receive} call produced.
 */
export interface OtlpReceiveResult {
  /** Minute buckets, ready for a store. */
  buckets: MetricBucket[];
  /** Data points dropped by a cap (series, names, name or label length) or for a time outside the accepted window. */
  dropped: number;
  /** Data points of kinds this receiver does not read (exponential histograms, summaries), or malformed. */
  unsupported: number;
}

type Json = Record<string, unknown>;

const DELTA = 1;
const CUMULATIVE = 2;

interface CumulativeState {
  start: string;
  count: number;
  sum: number;
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const arrayOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** OTLP/JSON writes 64-bit integers as strings and doubles as numbers; either may carry a value. */
const numberOf = (value: unknown): number | undefined => {
  if (typeof value === 'number') {
    // `1e999` is valid JSON and parses to Infinity.
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
};

/** The enum is an integer in OTLP/JSON, but some encoders write its name. */
const temporalityOf = (value: unknown): number | undefined => {
  if (value === DELTA || value === 'AGGREGATION_TEMPORALITY_DELTA') {
    return DELTA;
  }
  if (value === CUMULATIVE || value === 'AGGREGATION_TEMPORALITY_CUMULATIVE') {
    return CUMULATIVE;
  }
  return undefined;
};

const attributeValueOf = (value: unknown): string | undefined => {
  if (!isObject(value)) {
    return undefined;
  }
  if (typeof value.stringValue === 'string') {
    return value.stringValue;
  }
  if (typeof value.boolValue === 'boolean') {
    return String(value.boolValue);
  }
  const numeric = numberOf(value.intValue) ?? numberOf(value.doubleValue);
  if (numeric !== undefined) {
    return String(numeric);
  }
  if (value.arrayValue !== undefined || value.kvlistValue !== undefined) {
    return JSON.stringify(value.arrayValue ?? value.kvlistValue);
  }
  return undefined;
};

const labelsOf = (attributes: unknown): Record<string, string> => {
  const labels: Record<string, string> = {};
  for (const attribute of arrayOf(attributes)) {
    if (isObject(attribute) && typeof attribute.key === 'string') {
      const value = attributeValueOf(attribute.value);
      if (value !== undefined) {
        labels[attribute.key] = value;
      }
    }
  }
  return labels;
};

/** PostgreSQL refuses U+0000 in text and jsonb, and one refused row fails the whole batch it is written in. */
const hasNul = (text: string): boolean => text.includes('\u0000');

const instantOf = (nanos: unknown, fallback: DateTime): DateTime => {
  if (typeof nanos !== 'string' && typeof nanos !== 'number') {
    return fallback;
  }
  try {
    const millis = Number(BigInt(nanos) / 1_000_000n);
    const at = DateTime.fromMillis(millis, { zone: 'utc' });
    // Past the range Luxon represents, the result is invalid rather than an exception.
    return millis > 0 && at.isValid ? at : fallback;
  } catch {
    return fallback;
  }
};

/**
 * Turns OTLP/JSON metric exports (the body of `POST /v1/metrics` with `Content-Type: application/json`)
 * into minute buckets.
 *
 * - A **gauge** point, or a **non-monotonic sum** (an up-down counter), is one observation of its value.
 * - A **monotonic sum** contributes its increase. A delta point is the increase; a cumulative point is
 *   the difference from the previous point of the same series, so the first point of a series (and the
 *   first after the sender restarts, which shows as a new start time or a smaller total) only sets the
 *   baseline.
 * - A **histogram** contributes its count and sum the same way, with `min` and `max` when a delta point
 *   carries them. A cumulative histogram's extremes cover the sender's whole life, so they are replaced
 *   by the interval's mean.
 * - Exponential histograms and summaries are counted as unsupported.
 *
 * Labels are the point's attributes over the resource's `service.name`. Each name keeps at most
 * `maxSeriesPerName` label sets and the receiver at most `maxNames` names at a time: a sender that
 * puts a request id in an attribute cannot grow the table without bound. A series that has had no
 * point for `idleAfter` gives its place up. Names and label sets are capped in length too.
 *
 * A point must be timed between `maxAge` before now and `maxAhead` after it, or it is dropped. One
 * with no readable time counts as now.
 *
 * Keep one instance per process. It holds the cumulative baselines, so a fresh instance costs every
 * cumulative series one point.
 */
export class OtlpMetricsReceiver {
  private readonly maxSeriesPerName: number;
  private readonly maxNames: number;
  private readonly maxNameLength: number;
  private readonly maxLabelsLength: number;
  private readonly maxAge: Duration;
  private readonly maxAhead: Duration;
  private readonly idleAfter: Duration;
  /** When each series last had a point, by name and then by labels key. */
  private readonly series = new Map<string, Map<string, DateTime>>();
  private readonly cumulative = new Map<string, CumulativeState>();
  private sweptAt?: DateTime;

  /**
   * @param options - The caps, the accepted time window, and how long an idle series is kept.
   */
  constructor(options: OtlpMetricsReceiverOptions = {}) {
    this.maxSeriesPerName = options.maxSeriesPerName ?? 50;
    this.maxNames = options.maxNames ?? 500;
    this.maxNameLength = options.maxNameLength ?? 255;
    this.maxLabelsLength = options.maxLabelsLength ?? 2048;
    this.maxAge = options.maxAge ?? Duration.fromObject({ days: 1 });
    this.maxAhead = options.maxAhead ?? Duration.fromObject({ hours: 1 });
    this.idleAfter = options.idleAfter ?? Duration.fromObject({ days: 1 });
  }

  /**
   * Reads one export request.
   *
   * @param body - The parsed JSON body.
   * @param now - What the time window is measured from, and the time of a point that carries none. Defaults to now.
   * @throws {@link OtlpPayloadError} when the body has no `resourceMetrics` array.
   */
  receive(body: unknown, now: DateTime = DateTime.now()): OtlpReceiveResult {
    if (!isObject(body) || !Array.isArray(body.resourceMetrics)) {
      throw new OtlpPayloadError('Expected an OTLP metrics export with a resourceMetrics array');
    }
    this.evictIdle(now);
    const oldest = now.minus(this.maxAge);
    const newest = now.plus(this.maxAhead);
    const buckets = new Map<string, MetricBucket>();
    const result: OtlpReceiveResult = { buckets: [], dropped: 0, unsupported: 0 };

    const add = (name: string, labels: MetricLabels, at: DateTime, aggregate: MetricAggregate) => {
      const key = labelsKey(labels);
      const start = minuteOf(at);
      const id = `${name}\u0000${key}\u0000${start.toMillis()}`;
      const existing = buckets.get(id);
      buckets.set(
        id,
        existing === undefined
          ? { name, labels, labelsKey: key, start, aggregate }
          : { ...existing, aggregate: mergeAggregates(existing.aggregate, aggregate) },
      );
    };

    for (const resourceMetrics of body.resourceMetrics) {
      if (!isObject(resourceMetrics)) {
        continue;
      }
      const resource = labelsOf(isObject(resourceMetrics.resource) ? resourceMetrics.resource.attributes : undefined);
      const base: Record<string, string> = resource['service.name'] === undefined ? {} : { 'service.name': resource['service.name'] };

      for (const scopeMetrics of arrayOf(resourceMetrics.scopeMetrics)) {
        for (const metric of isObject(scopeMetrics) ? arrayOf(scopeMetrics.metrics) : []) {
          if (!isObject(metric) || typeof metric.name !== 'string' || metric.name === '' || hasNul(metric.name)) {
            result.unsupported += 1;
            continue;
          }
          const name = metric.name;
          const shape = isObject(metric.gauge)
            ? metric.gauge
            : isObject(metric.sum)
              ? metric.sum
              : isObject(metric.histogram)
                ? metric.histogram
                : undefined;
          if (shape === undefined) {
            const other = isObject(metric.exponentialHistogram) ? metric.exponentialHistogram : isObject(metric.summary) ? metric.summary : undefined;
            result.unsupported += Math.max(1, arrayOf(other?.dataPoints).length);
            continue;
          }
          const temporality = temporalityOf(shape.aggregationTemporality);
          const monotonic = shape === metric.sum && shape.isMonotonic === true;

          for (const point of arrayOf(shape.dataPoints)) {
            if (!isObject(point)) {
              result.unsupported += 1;
              continue;
            }
            const labels: MetricLabels = { ...base, ...labelsOf(point.attributes) };
            if (Object.entries(labels).some(([label, value]) => hasNul(label) || hasNul(value))) {
              result.unsupported += 1;
              continue;
            }
            const at = instantOf(point.timeUnixNano, now);
            const key = labelsKey(labels);
            // The window first: a point that is not kept must not take up a series.
            if (at < oldest || at > newest || !this.admit(name, key, now)) {
              result.dropped += 1;
              continue;
            }
            const seriesId = `${name}\u0000${key}`;
            const start = String(point.startTimeUnixNano ?? '');

            if (shape === metric.histogram) {
              const count = numberOf(point.count);
              const sum = numberOf(point.sum);
              if (count === undefined || sum === undefined) {
                result.unsupported += 1;
                continue;
              }
              if (temporality === CUMULATIVE) {
                const increase = this.increase(seriesId, start, sum, count);
                if (increase !== undefined && increase.count > 0) {
                  const mean = increase.sum / increase.count;
                  add(name, labels, at, { count: increase.count, sum: increase.sum, min: mean, max: mean, last: mean });
                }
              } else if (count > 0) {
                const mean = sum / count;
                add(name, labels, at, { count, sum, min: numberOf(point.min) ?? mean, max: numberOf(point.max) ?? mean, last: mean });
              }
              continue;
            }

            const value = numberOf(point.asDouble) ?? numberOf(point.asInt);
            if (value === undefined) {
              result.unsupported += 1;
              continue;
            }
            if (monotonic && temporality === CUMULATIVE) {
              const increase = this.increase(seriesId, start, value);
              if (increase !== undefined) {
                add(name, labels, at, aggregateOf(increase.sum));
              }
            } else {
              add(name, labels, at, aggregateOf(value));
            }
          }
        }
      }
    }
    result.buckets = [...buckets.values()].sort((a, b) => a.start.toMillis() - b.start.toMillis());
    return result;
  }

  /** Whether a series may be kept, registering it if it is new and there is room. Marks a kept one as live. */
  private admit(name: string, key: string, now: DateTime): boolean {
    if (name.length > this.maxNameLength || key.length > this.maxLabelsLength) {
      return false;
    }
    const known = this.series.get(name);
    if (known === undefined && this.series.size >= this.maxNames) {
      return false;
    }
    const seen = known ?? new Map<string, DateTime>();
    if (!seen.has(key) && seen.size >= this.maxSeriesPerName) {
      return false;
    }
    seen.set(key, now);
    this.series.set(name, seen);
    return true;
  }

  /**
   * Forgets every series with no point for `idleAfter`, and any name left with none. Runs at most once
   * a minute, since it walks every series.
   */
  private evictIdle(now: DateTime): void {
    if (this.sweptAt !== undefined && now < this.sweptAt.plus({ minutes: 1 })) {
      return;
    }
    this.sweptAt = now;
    const cutoff = now.minus(this.idleAfter);
    for (const [name, seen] of this.series) {
      for (const [key, lastSeen] of seen) {
        if (lastSeen < cutoff) {
          seen.delete(key);
          this.cumulative.delete(`${name}\u0000${key}`);
        }
      }
      if (seen.size === 0) {
        this.series.delete(name);
      }
    }
  }

  /**
   * The increase of a cumulative series since its previous point, or `undefined` when this point only
   * sets the baseline (first sight, a new start time, or a total that went backwards).
   *
   * @param sum - The point's running total.
   * @param count - The point's running observation count, for a histogram; zero for a sum.
   */
  private increase(seriesId: string, start: string, sum: number, count = 0): { count: number; sum: number } | undefined {
    const previous = this.cumulative.get(seriesId);
    this.cumulative.set(seriesId, { start, count, sum });
    if (previous === undefined || previous.start !== start || sum < previous.sum || count < previous.count) {
      return undefined;
    }
    return { count: count - previous.count, sum: sum - previous.sum };
  }
}
