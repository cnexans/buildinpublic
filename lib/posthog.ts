import { RANGE_BUCKETS, RANGE_KEYS, type Bucket, type RangeKey } from "./ranges";

export type { Bucket, RangeKey } from "./ranges";

const POSTHOG_HOST = process.env.POSTHOG_HOST || "https://us.posthog.com";
const POSTHOG_API_KEY = process.env.POSTHOG_API_KEY!;

// Project IDs are configured via env var as comma-separated values, e.g. "46842,87013"
const POSTHOG_PROJECT_IDS = (process.env.POSTHOG_PROJECT_IDS || "")
  .split(",")
  .map((id) => parseInt(id.trim(), 10))
  .filter((id) => !isNaN(id));

// Map domains to projects via regex patterns.
// First match wins. Unmatched non-empty domains go to "Otros".
// Private projects (private: true) count in totals but show masked name in the list.
export type ProjectMapping = {
  name: string;
  url?: string;
  patterns: RegExp[];
  private?: boolean;
  color: string;
};

export const OTRAS_APLICACIONES = "Mis sitios web";

export const PROJECT_MAPPINGS: ProjectMapping[] = [
  {
    name: "Planify.la",
    url: "https://planify.la",
    patterns: [/planify/i],
    color: "#2563EB",
  },
  {
    name: "Impuesti.to",
    url: "https://impuesti.to",
    patterns: [/gananciasfacil/i, /impuesti\.to/i],
    color: "#059669",
  },
  {
    name: "Mochila",
    url: "https://mochila.page",
    patterns: [/mochila\.page/i],
    color: "#7A3CFF",
  },
  // Private domains configured via PRIVATE_DOMAIN_PATTERNS env var
  // (comma-separated patterns, e.g. "myapp,secret-project")
  ...(process.env.PRIVATE_DOMAIN_PATTERNS
    ? [
        {
          name: "Mis sitios web",
          patterns: process.env.PRIVATE_DOMAIN_PATTERNS.split(",").map(
            (p) => new RegExp(p.trim(), "i")
          ),
          color: "#DB2777",
        },
      ]
    : []),
  {
    name: "Mis sitios web",
    url: "https://codex.cnexans.com",
    patterns: [/codex/i],
    color: "#DB2777",
  },
  {
    name: "Mis sitios web",
    url: "https://cnexans.com",
    patterns: [/cnexans\.com$/, /carlosnexans/i, /home-kohl/i],
    color: "#DB2777",
  },
];

// Where each range starts. Weeks start on Monday, and weekly ranges start on
// a Monday so the first bucket is a full week.
const RANGE_STARTS: Record<RangeKey, string> = {
  "30d": "today() - 29",
  "3m": "toStartOfWeek(today() - 90, 1)",
  "6m": "toStartOfWeek(today() - 181, 1)",
};

// `date` is the first day of the bucket (the day, or the Monday of the week).
export type TrendPoint = { date: string; value: number };

export type ProjectStats = {
  name: string;
  url?: string;
  private?: boolean;
  color: string;
  pageviews: number;
  sessions: number;
  // Unique users (PostHog persons) over the whole range.
  visitors: number;
  domains: string[];
  pvTrend: TrendPoint[];
  sessTrend: TrendPoint[];
  visTrend: TrendPoint[];
};

export type RangeMetrics = {
  bucket: Bucket;
  totalPageviews: number;
  totalSessions: number;
  totalVisitors: number;
  pageviewsTrend: TrendPoint[];
  sessionsTrend: TrendPoint[];
  visitorsTrend: TrendPoint[];
  topProjects: ProjectStats[];
};

export type AggregatedMetrics = {
  ranges: Record<RangeKey, RangeMetrics>;
  fetchedAt: string;
};

async function posthogFetch(path: string, options?: RequestInit) {
  const url = `${POSTHOG_HOST}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${POSTHOG_API_KEY}`,
      "Content-Type": "application/json",
      ...options?.headers,
    },
  });
  if (!res.ok) {
    throw new Error(`PostHog API error ${res.status}: ${await res.text()}`);
  }
  return res.json();
}

async function queryHogQL(projectId: number, query: string) {
  return posthogFetch(`/api/projects/${projectId}/query`, {
    method: "POST",
    body: JSON.stringify({
      query: {
        kind: "HogQLQuery",
        query,
      },
    }),
  });
}

// Unique sessions and users can't be added up: someone who visits on 5 days
// is 1 user in the range, not 5. So PostHog does the distinct counts for every
// grouping the dashboard shows, and this code only adds up counts from
// different PostHog projects (whose users are separate anyway).
type RowKind = "bucket_proj" | "proj" | "bucket" | "total";
// kind, bucket start, project, pageviews, sessions, users, domains (comma-separated)
type RawRow = [RowKind, string, string, number, number, number, string];

function sqlString(s: string) {
  return `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

// The project mapping has to run inside the query so users can be
// deduplicated per project; JS regexes become re2 patterns for match().
function projectExpression(domain: string) {
  const branches = PROJECT_MAPPINGS.flatMap((m) =>
    m.patterns.map((p) => {
      const re2 = (p.flags.includes("i") ? "(?i)" : "") + p.source;
      return `match(${domain}, ${sqlString(re2)}), ${sqlString(m.name)}`;
    })
  );
  return `multiIf(${branches.join(", ")}, ${sqlString(OTRAS_APLICACIONES)})`;
}

async function fetchRangeRows(projectId: number, range: RangeKey): Promise<RawRow[]> {
  const bucket = RANGE_BUCKETS[range];
  const start = RANGE_STARTS[range];
  const bucketExpr = bucket === "day" ? "toDate(timestamp)" : "toStartOfWeek(timestamp, 1)";

  const base = `(
    SELECT
      ${bucketExpr} AS bucket,
      domain(properties.$current_url) AS dom,
      ${projectExpression("dom")} AS proj,
      properties.$session_id AS session_id,
      person_id
    FROM events
    WHERE event = '$pageview'
      AND timestamp >= ${start}
      AND timestamp <= now()
      AND properties.$current_url IS NOT NULL
      AND dom != ''
  )`;
  const measures = `count() AS pvs, uniqExact(session_id) AS sess, uniqExact(person_id) AS vis`;

  // The /query API returns only 100 rows unless the outer query sets a LIMIT.
  // UNION ALL takes column names from the first SELECT; the others must not
  // alias anything as `bucket`, or it would shadow the column in their WHERE.
  const result = await queryHogQL(
    projectId,
    `SELECT * FROM (
       SELECT 'bucket_proj' AS kind, bucket, proj, ${measures}, '' AS doms FROM ${base} GROUP BY bucket, proj
       UNION ALL
       SELECT 'proj' AS kind, toDate('1970-01-01') AS no_bucket, proj, ${measures}, arrayStringConcat(groupUniqArray(dom), ',') AS doms FROM ${base} GROUP BY proj
       UNION ALL
       SELECT 'bucket' AS kind, bucket, '' AS proj, ${measures}, '' AS doms FROM ${base} GROUP BY bucket
       UNION ALL
       SELECT 'total' AS kind, toDate('1970-01-01') AS no_bucket, '' AS proj, ${measures}, '' AS doms FROM ${base}
     )
     ORDER BY kind, bucket, proj
     LIMIT 50000`
  );

  return result?.results ?? [];
}

// One query per range, run one after another so a project never has more
// than one query in flight (PostHog limits concurrent queries per project).
async function fetchProjectData(projectId: number) {
  const byRange = {} as Record<RangeKey, RawRow[]>;
  for (const range of RANGE_KEYS) {
    byRange[range] = await fetchRangeRows(projectId, range);
  }
  return byRange;
}

function mappingFor(name: string): ProjectMapping | undefined {
  return (
    PROJECT_MAPPINGS.find((m) => m.name === name && m.url) ??
    PROJECT_MAPPINGS.find((m) => m.name === name)
  );
}

type Counts = { pageviews: number; sessions: number; visitors: number };
type Trends = { pv: Map<string, number>; sess: Map<string, number>; vis: Map<string, number> };

const emptyCounts = (): Counts => ({ pageviews: 0, sessions: 0, visitors: 0 });
const emptyTrends = (): Trends => ({ pv: new Map(), sess: new Map(), vis: new Map() });

function addCounts(c: Counts, pvs: number, sess: number, vis: number) {
  c.pageviews += pvs;
  c.sessions += sess;
  c.visitors += vis;
}

function addToMap(map: Map<string, number>, key: string, value: number) {
  map.set(key, (map.get(key) ?? 0) + value);
}

function addTrends(t: Trends, bucket: string, pvs: number, sess: number, vis: number) {
  addToMap(t.pv, bucket, pvs);
  addToMap(t.sess, bucket, sess);
  addToMap(t.vis, bucket, vis);
}

// Every series uses the same axis, with 0 where a project had no traffic,
// so series can be added up point by point and lines don't skip empty days.
function toPoints(map: Map<string, number>, axis: string[]): TrendPoint[] {
  return axis.map((date) => ({ date, value: map.get(date) ?? 0 }));
}

function buildRange(range: RangeKey, rows: RawRow[]): RangeMetrics {
  const projectCounts = new Map<string, Counts & { domains: string[] }>();
  const projectTrends = new Map<string, Trends>();
  const globalTrends = emptyTrends();
  const total = emptyCounts();

  for (const [kind, bucket, proj, pvs, sess, vis, doms] of rows) {
    switch (kind) {
      case "bucket_proj": {
        if (!projectTrends.has(proj)) projectTrends.set(proj, emptyTrends());
        addTrends(projectTrends.get(proj)!, bucket, pvs, sess, vis);
        break;
      }
      case "proj": {
        if (!projectCounts.has(proj)) projectCounts.set(proj, { ...emptyCounts(), domains: [] });
        const p = projectCounts.get(proj)!;
        addCounts(p, pvs, sess, vis);
        for (const d of doms.split(",")) if (d && !p.domains.includes(d)) p.domains.push(d);
        break;
      }
      case "bucket":
        addTrends(globalTrends, bucket, pvs, sess, vis);
        break;
      case "total":
        addCounts(total, pvs, sess, vis);
        break;
    }
  }

  const axis = Array.from(globalTrends.pv.keys()).sort();

  const topProjects: ProjectStats[] = Array.from(projectCounts.entries())
    .map(([name, counts]) => {
      const mapping = mappingFor(name);
      const trends = projectTrends.get(name) ?? emptyTrends();
      return {
        name,
        url: mapping?.url,
        private: mapping?.private,
        color: mapping?.color ?? "#6B7280",
        ...counts,
        pvTrend: toPoints(trends.pv, axis),
        sessTrend: toPoints(trends.sess, axis),
        visTrend: toPoints(trends.vis, axis),
      };
    })
    .sort((a, b) => b.pageviews - a.pageviews);

  return {
    bucket: RANGE_BUCKETS[range],
    totalPageviews: total.pageviews,
    totalSessions: total.sessions,
    totalVisitors: total.visitors,
    pageviewsTrend: toPoints(globalTrends.pv, axis),
    sessionsTrend: toPoints(globalTrends.sess, axis),
    visitorsTrend: toPoints(globalTrends.vis, axis),
    topProjects,
  };
}

export async function fetchAggregatedMetrics(): Promise<AggregatedMetrics> {
  const results = await Promise.allSettled(
    POSTHOG_PROJECT_IDS.map((id) => fetchProjectData(id))
  );

  const fulfilled = results.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<Awaited<ReturnType<typeof fetchProjectData>>>[];

  if (fulfilled.length === 0) {
    const errors = (results as PromiseRejectedResult[]).map((r) => r.reason).join("; ");
    throw new Error(`All PostHog requests failed: ${errors}`);
  }

  const ranges = {} as Record<RangeKey, RangeMetrics>;
  for (const range of RANGE_KEYS) {
    ranges[range] = buildRange(range, fulfilled.flatMap((r) => r.value[range]));
  }

  return { ranges, fetchedAt: new Date().toISOString() };
}
