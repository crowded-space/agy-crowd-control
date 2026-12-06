import type { Clock } from "../shared/clock.js";
import { SystemClock } from "../shared/clock.js";
import { StreamError } from "../shared/errors.js";
import type { AggregatorConfig, BucketSummary, MetricSample } from "../shared/types.js";

/**
 * Time-Bucketed Streaming Metric & Percentile Aggregator.
 * See `docs/SPEC.md` Section 3.2.
 */
export class MetricAggregator {
  protected readonly config: AggregatorConfig;
  protected readonly clock: Clock;

  constructor(config: AggregatorConfig, clock: Clock = new SystemClock()) {
    this.config = config;
    this.clock = clock;
  }

  record(_sample: MetricSample): void {
    throw new StreamError("NOT_IMPLEMENTED", "MetricAggregator.record not implemented");
  }

  queryBuckets(_metric: string, _fromMs?: number, _toMs?: number): BucketSummary[] {
    throw new StreamError("NOT_IMPLEMENTED", "MetricAggregator.queryBuckets not implemented");
  }

  getOverallSummary(_metric: string): BucketSummary | null {
    throw new StreamError("NOT_IMPLEMENTED", "MetricAggregator.getOverallSummary not implemented");
  }

  listMetrics(): string[] {
    throw new StreamError("NOT_IMPLEMENTED", "MetricAggregator.listMetrics not implemented");
  }
}
