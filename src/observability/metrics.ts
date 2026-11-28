/** Registro mínimo de métricas em memória, exposto em texto Prometheus. Sem dependências. */
type Labels = Record<string, string>;

const key = (name: string, labels: Labels) =>
  `${name}{${Object.entries(labels).sort().map(([k, v]) => `${k}="${v}"`).join(",")}}`;

class Metrics {
  private counters = new Map<string, number>();
  private gauges = new Map<string, number>();
  private latency = { sum: 0, count: 0 };

  inc(name: string, labels: Labels = {}, by = 1): void {
    const k = key(name, labels);
    this.counters.set(k, (this.counters.get(k) ?? 0) + by);
  }
  set(name: string, value: number, labels: Labels = {}): void {
    this.gauges.set(key(name, labels), value);
  }
  observeLatency(ms: number): void {
    this.latency.sum += ms;
    this.latency.count += 1;
  }
  render(): string {
    const lines: string[] = [];
    for (const [k, v] of this.counters) lines.push(`${k} ${v}`);
    for (const [k, v] of this.gauges) lines.push(`${k} ${v}`);
    lines.push(`wager_processing_latency_ms_sum ${this.latency.sum}`);
    lines.push(`wager_processing_latency_ms_count ${this.latency.count}`);
    return lines.join("\n") + "\n";
  }
}

export const metrics = new Metrics();

export const M = {
  transactions: "wager_transactions_total",        // label: status
  duplicates: "wager_duplicates_detected_total",
  retries: "wager_retries_total",
  dlq: "wager_dlq_messages_total",
  lockConflicts: "wager_lock_conflicts_total",
  outboxLag: "wager_outbox_lag_seconds",
  reconDivergence: "wager_reconciliation_divergences_total",
} as const;