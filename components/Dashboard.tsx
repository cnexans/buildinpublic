"use client";

import * as React from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  XAxis,
  YAxis,
} from "recharts";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { ProjectFilter } from "@/components/DomainFilter";
import { RangeSelector } from "@/components/RangeSelector";
import type { AggregatedMetrics, Bucket, ProjectStats, TrendPoint } from "@/lib/posthog";
import { DEFAULT_RANGE, type RangeKey } from "@/lib/ranges";
import { useTranslations, useLocale } from "next-intl";

function formatDate(dateStr: string, locale: string) {
  // "YYYY-MM-DD" parses as UTC midnight, which is the previous day west of
  // UTC; build the date in local time instead.
  const [y, m, day] = dateStr.split("-").map(Number);
  const d = new Date(y, m - 1, day);
  return d.toLocaleDateString(locale === "es" ? "es-ES" : "en-US", { day: "numeric", month: "short" });
}

type DashboardProps = {
  metrics: AggregatedMetrics;
};

export function Dashboard({ metrics }: DashboardProps) {
  const [selectedProjects, setSelectedProjects] = React.useState<string[]>([]);
  const [range, setRange] = React.useState<RangeKey>(DEFAULT_RANGE);
  const t = useTranslations();
  const locale = useLocale();

  const current = metrics.ranges[range];
  const allSelected = selectedProjects.length === 0;
  const topProjects = current.topProjects;

  // The filter lists every project seen in any range, so switching ranges
  // never hides a project from the list.
  const filterProjects = React.useMemo(() => {
    const seen = new Map<string, ProjectStats>();
    for (const r of Object.values(metrics.ranges))
      for (const p of r.topProjects) if (!seen.has(p.name)) seen.set(p.name, p);
    return Array.from(seen.values());
  }, [metrics]);

  const filteredProjects: ProjectStats[] = allSelected
    ? topProjects
    : topProjects.filter((p) => selectedProjects.includes(p.name));

  const sum = (pick: (p: ProjectStats) => number) =>
    filteredProjects.reduce((s, p) => s + pick(p), 0);

  const kpiPageviews = allSelected ? current.totalPageviews : sum((p) => p.pageviews);
  const kpiVisitors = allSelected ? current.totalVisitors : sum((p) => p.visitors);
  const kpiSessions = allSelected ? current.totalSessions : sum((p) => p.sessions);

  // Project series share one axis, so they add up point by point.
  const sumTrends = (pick: (p: ProjectStats) => TrendPoint[]): TrendPoint[] => {
    const base = current.pageviewsTrend.map((pt) => ({ date: pt.date, value: 0 }));
    for (const p of filteredProjects) pick(p).forEach((pt, i) => (base[i].value += pt.value));
    return base;
  };

  const pageviewsTrend = allSelected ? current.pageviewsTrend : sumTrends((p) => p.pvTrend);
  const sessionsTrend = allSelected ? current.sessionsTrend : sumTrends((p) => p.sessTrend);
  const visitorsTrend = allSelected ? current.visitorsTrend : sumTrends((p) => p.visTrend);

  const rangeLong = t(`range.${range}.long`);
  const chartDescription = t("dashboard.chartDescription", {
    bucket: t(`bucket.${current.bucket}`),
    range: t(`range.${range}.inline`),
  });
  // The last bucket is today or this week, so it is still filling up.
  const lastDate = current.pageviewsTrend.at(-1)?.date;
  const tooltipLabel = (date: string) => {
    const label =
      current.bucket === "week"
        ? t("dashboard.weekOf", { date: formatDate(date, locale) })
        : formatDate(date, locale);
    return date === lastDate ? `${label} · ${t("dashboard.inProgress")}` : label;
  };

  const pvChartConfig = {
    value: { label: t("kpi.pageviews"), color: "var(--color-chart-1)" },
  } satisfies ChartConfig;

  const sessChartConfig = {
    value: { label: t("kpi.sessions"), color: "var(--color-chart-2)" },
  } satisfies ChartConfig;

  const visChartConfig = {
    value: { label: t("dashboard.visitorsChart"), color: "var(--color-chart-3)" },
  } satisfies ChartConfig;

  return (
    <div className="flex flex-col gap-8">
      {/* Filter bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-4">
        <ProjectFilter
          projects={filterProjects}
          selected={selectedProjects}
          onChange={setSelectedProjects}
        />
        {!allSelected && (
          <span className="text-sm text-muted-foreground">
            {selectedProjects.length === 1
              ? t("dashboard.projectsSelected", { count: selectedProjects.length })
              : t("dashboard.projectsSelectedPlural", { count: selectedProjects.length })}
          </span>
        )}
        </div>
        <RangeSelector value={range} onChange={setRange} />
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>{t("kpi.pageviews")}</CardDescription>
            <CardTitle className="text-3xl tabular-nums">
              {kpiPageviews.toLocaleString("en-US")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-muted-foreground">{rangeLong}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>{t("kpi.uniqueVisitors")}</CardDescription>
            <CardTitle className="text-3xl tabular-nums">
              {kpiVisitors.toLocaleString("en-US")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-muted-foreground">{rangeLong}</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>{t("kpi.sessions")}</CardDescription>
            <CardTitle className="text-3xl tabular-nums">
              {kpiSessions.toLocaleString("en-US")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-muted-foreground">{rangeLong}</p>
          </CardContent>
        </Card>
      </div>

      {/* Top Projects */}
      <Card>
        <CardHeader>
          <CardTitle>{t("dashboard.topProjects")}</CardTitle>
          <CardDescription>
            {t("dashboard.topProjectsDescription", { range: t(`range.${range}.inline`) })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {filteredProjects.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4">
              {t("dashboard.noProjectData")}
            </p>
          ) : (
            <div className="space-y-4">
              {filteredProjects.map((p) => {
                const max = filteredProjects[0].pageviews;
                const pct = max > 0 ? (p.pageviews / max) * 100 : 0;
                return (
                  <div key={p.name}>
                    <div className="mb-1">
                      <span className="text-sm font-medium inline-flex items-center gap-1.5">
                        <span
                          className="inline-block size-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: p.color }}
                        />
                        {p.url ? (
                          <a
                            href={p.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="hover:underline"
                          >
                            {p.name}
                          </a>
                        ) : (
                          p.name
                        )}
                      </span>
                      <div className="flex gap-4 text-xs text-muted-foreground mt-0.5 ml-4">
                        <span>{p.pageviews.toLocaleString()} {t("dashboard.views")}</span>
                        <span>{p.sessions.toLocaleString()} {t("dashboard.sessionsLabel")}</span>
                        <span>{p.visitors.toLocaleString()} {t("dashboard.visitors")}</span>
                      </div>
                    </div>
                    <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${pct}%`, backgroundColor: p.color }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <TrendChart
          title={t("dashboard.pageviewsChart")}
          description={chartDescription}
          data={pageviewsTrend}
          config={pvChartConfig}
          noDataLabel={t("dashboard.noData")}
          locale={locale}
          bucket={current.bucket}
          tooltipLabel={tooltipLabel}
        />
        <TrendChart
          title={t("dashboard.sessionsChart")}
          description={chartDescription}
          data={sessionsTrend}
          config={sessChartConfig}
          noDataLabel={t("dashboard.noData")}
          locale={locale}
          bucket={current.bucket}
          tooltipLabel={tooltipLabel}
        />
        <TrendChart
          title={t("dashboard.visitorsChart")}
          description={chartDescription}
          data={visitorsTrend}
          config={visChartConfig}
          noDataLabel={t("dashboard.noData")}
          locale={locale}
          bucket={current.bucket}
          tooltipLabel={tooltipLabel}
        />
      </div>
    </div>
  );
}

function TrendChart({
  title,
  description,
  data,
  config,
  noDataLabel,
  locale,
  bucket,
  tooltipLabel,
}: {
  title: string;
  description: string;
  data: TrendPoint[];
  config: ChartConfig;
  noDataLabel: string;
  locale: string;
  bucket: Bucket;
  tooltipLabel: (date: string) => string;
}) {
  // Titles have spaces and accents, which break url(#...) references.
  const gradientId = `fill-${React.useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        {data.length === 0 ? (
          <div className="h-[200px] flex items-center justify-center text-muted-foreground text-sm">
            {noDataLabel}
          </div>
        ) : (
          <ChartContainer config={config} className="h-[200px] w-full">
            <AreaChart key={`${bucket}-${data.length}`} data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--color-value)" stopOpacity={0.3} />
                  <stop offset="100%" stopColor="var(--color-value)" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="date"
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                tickFormatter={(v) => formatDate(v, locale)}
                interval="preserveStartEnd"
                minTickGap={40}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                tickMargin={4}
                tickFormatter={(v) =>
                  v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(v)
                }
                width={40}
              />
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    labelFormatter={(label) => tooltipLabel(String(label))}
                  />
                }
              />
              <Area
                dataKey="value"
                type="monotone"
                stroke="var(--color-value)"
                fill={`url(#${gradientId})`}
                strokeWidth={2}
              />
            </AreaChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}
