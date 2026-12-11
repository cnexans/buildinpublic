// Time ranges the dashboard offers. Shared by the server (queries) and the
// client (selector), so it must not import anything server-only.
// Long ranges use weekly buckets so the charts stay readable.
export const RANGE_BUCKETS = {
  "30d": "day",
  "3m": "week",
  "6m": "week",
} as const;

export type RangeKey = keyof typeof RANGE_BUCKETS;
export type Bucket = (typeof RANGE_BUCKETS)[RangeKey];
export const RANGE_KEYS = Object.keys(RANGE_BUCKETS) as RangeKey[];
export const DEFAULT_RANGE: RangeKey = "30d";
