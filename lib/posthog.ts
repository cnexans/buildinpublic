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

export type DailyPoint = { date: string; value: number };

export type ProjectStats = {
  name: string;
  url?: string;
  private?: boolean;
  color: string;
  pageviews: number;
  sessions: number;
  visitors: number;
  domains: string[];
  pvTrend: DailyPoint[];
  sessTrend: DailyPoint[];
  visTrend: DailyPoint[];
};

export type AggregatedMetrics = {
  totalPageviews: number;
  totalSessions: number;
  totalVisitors: number;
  recentPageviews: number;
  recentSessions: number;
  recentVisitors: number;
  pageviewsTrend: DailyPoint[];
  sessionsTrend: DailyPoint[];
  visitorsTrend: DailyPoint[];
  topProjects: ProjectStats[];
  allProjects: string[];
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

function getDateRange() {
  const to = new Date();
  const from = new Date();
  from.setDate(from.getDate() - 30);
  return {
    date_from: from.toISOString().split("T")[0],
    date_to: to.toISOString().split("T")[0],
  };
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

// Unique sessions and visitors can't be added up: someone who visits on 5
// days is 1 visitor in the month, not 5. So PostHog does the distinct counts
// for every grouping the dashboard shows, and this code only adds up counts
// from different PostHog projects (whose visitors are separate anyway).
type RowKind = "day_proj" | "proj" | "day" | "total" | "recent";
// kind, day, project, pageviews, sessions, visitors, domains (comma-separated)
type RawRow = [RowKind, string, string, number, number, number, string];

function sqlString(s: string) {
  return `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

// The project mapping has to run inside the query so visitors can be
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

async function fetchProjectData(projectId: number) {
  const { date_from } = getDateRange();

  // No upper date bound like '<= YYYY-MM-DD': that means midnight and drops today.
  const base = `(
    SELECT
      toDate(timestamp) AS day,
      domain(properties.$current_url) AS dom,
      ${projectExpression("dom")} AS proj,
      properties.$session_id AS session_id,
      person_id
    FROM events
    WHERE event = '$pageview'
      AND timestamp >= '${date_from}'
      AND timestamp <= now()
      AND properties.$current_url IS NOT NULL
      AND dom != ''
  )`;
  const measures = `count() AS pvs, uniqExact(session_id) AS sess, uniqExact(person_id) AS vis`;

  // The /query API returns only 100 rows unless the outer query sets a LIMIT.
  // UNION ALL takes column names from the first SELECT; the others must not
  // alias anything as `day`, or it would shadow the column in their WHERE.
  const result = await queryHogQL(
    projectId,
    `SELECT * FROM (
       SELECT 'day_proj' AS kind, day, proj, ${measures}, '' AS doms FROM ${base} GROUP BY day, proj
       UNION ALL
       SELECT 'proj' AS kind, toDate('1970-01-01') AS no_day, proj, ${measures}, arrayStringConcat(groupUniqArray(dom), ',') AS doms FROM ${base} GROUP BY proj
       UNION ALL
       SELECT 'day' AS kind, day, '' AS proj, ${measures}, '' AS doms FROM ${base} GROUP BY day
       UNION ALL
       SELECT 'total' AS kind, toDate('1970-01-01') AS no_day, '' AS proj, ${measures}, '' AS doms FROM ${base}
       UNION ALL
       SELECT 'recent' AS kind, toDate('1970-01-01') AS no_day, '' AS proj, ${measures}, '' AS doms FROM ${base} WHERE day >= today() - 2
     )
     ORDER BY kind, day, proj
     LIMIT 50000`
  );

  const rows: RawRow[] = result?.results ?? [];
  return { rows };
}

function addToTrendMap(map: Map<string, number>, date: string, value: number) {
  map.set(date, (map.get(date) ?? 0) + value);
}

function trendMapToPoints(map: Map<string, number>): DailyPoint[] {
  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, value]) => ({ date, value }));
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

function addTrends(t: Trends, day: string, pvs: number, sess: number, vis: number) {
  addToTrendMap(t.pv, day, pvs);
  addToTrendMap(t.sess, day, sess);
  addToTrendMap(t.vis, day, vis);
}

function processAllRows(allRows: RawRow[]) {
  const projectCounts = new Map<string, Counts & { domains: string[] }>();
  const projectTrends = new Map<string, Trends>();
  const globalTrends = emptyTrends();
  const total = emptyCounts();
  const recent = emptyCounts();

  for (const [kind, day, proj, pvs, sess, vis, doms] of allRows) {
    switch (kind) {
      case "day_proj": {
        if (!projectTrends.has(proj)) projectTrends.set(proj, emptyTrends());
        addTrends(projectTrends.get(proj)!, day, pvs, sess, vis);
        break;
      }
      case "proj": {
        if (!projectCounts.has(proj)) projectCounts.set(proj, { ...emptyCounts(), domains: [] });
        const p = projectCounts.get(proj)!;
        addCounts(p, pvs, sess, vis);
        for (const d of doms.split(",")) if (d && !p.domains.includes(d)) p.domains.push(d);
        break;
      }
      case "day":
        addTrends(globalTrends, day, pvs, sess, vis);
        break;
      case "total":
        addCounts(total, pvs, sess, vis);
        break;
      case "recent":
        addCounts(recent, pvs, sess, vis);
        break;
    }
  }

  const projects: ProjectStats[] = Array.from(projectCounts.entries())
    .map(([name, counts]) => {
      const mapping = mappingFor(name);
      const trends = projectTrends.get(name) ?? emptyTrends();
      return {
        name,
        url: mapping?.url,
        private: mapping?.private,
        color: mapping?.color ?? "#6B7280",
        ...counts,
        pvTrend: trendMapToPoints(trends.pv),
        sessTrend: trendMapToPoints(trends.sess),
        visTrend: trendMapToPoints(trends.vis),
      };
    })
    .sort((a, b) => b.pageviews - a.pageviews);

  return {
    projects,
    total,
    recent,
    pageviewsTrend: trendMapToPoints(globalTrends.pv),
    sessionsTrend: trendMapToPoints(globalTrends.sess),
    visitorsTrend: trendMapToPoints(globalTrends.vis),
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

  const allRows: RawRow[] = fulfilled.flatMap((r) => r.value.rows);

  const { projects: topProjects, total, recent, pageviewsTrend, sessionsTrend, visitorsTrend } =
    processAllRows(allRows);

  return {
    totalPageviews: total.pageviews,
    totalSessions: total.sessions,
    totalVisitors: total.visitors,
    recentPageviews: recent.pageviews,
    recentSessions: recent.sessions,
    recentVisitors: recent.visitors,
    pageviewsTrend,
    sessionsTrend,
    visitorsTrend,
    topProjects,
    allProjects: topProjects.map((p) => p.name),
    fetchedAt: new Date().toISOString(),
  };
}
