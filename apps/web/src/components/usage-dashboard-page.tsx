import { useDeferredValue, useMemo, useState } from "react";
import { SignInButton, UserButton } from "@clerk/clerk-react";
import { Link } from "@tanstack/react-router";
import { api } from "@tokenusage/backend/convex/_generated/api";
import { Authenticated, AuthLoading, Unauthenticated, useQuery } from "convex/react";

import {
  Activity,
  Boxes,
  DollarSign,
  FolderKanban,
  KeyRound,
  RefreshCw,
  SearchX,
  Sparkles,
} from "lucide-react";

import { Badge } from "@tokenusage/ui/components/badge";
import { Button } from "@tokenusage/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@tokenusage/ui/components/card";
import { Input } from "@tokenusage/ui/components/input";
import { Label } from "@tokenusage/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tokenusage/ui/components/select";
import { Skeleton } from "@tokenusage/ui/components/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@tokenusage/ui/components/table";

const usageApi = (api as any).privateData;
const DAY = 24 * 60 * 60 * 1000;

type DashboardFilters = {
  adapter?: string;
  project?: string;
  model?: string;
  from?: number;
  to?: number;
};

type DashboardData = {
  summary: {
    totalSessions: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    totalTokens: number;
    totalCostUsd: number;
    activeAdapters: number;
    activeProjects: number;
    activeModels: number;
    latestCapturedAt: number | null;
  };
  filters: {
    adapters: string[];
    projects: string[];
    models: string[];
  };
  breakdowns: {
    adapters: BreakdownRow[];
    projects: BreakdownRow[];
    models: BreakdownRow[];
    providers: BreakdownRow[];
  };
  sessions: SessionRow[];
};

type BreakdownRow = {
  label: string;
  sessionCount: number;
  totalTokens: number;
  totalCostUsd: number;
};

type SessionRow = {
  id: string;
  adapter: string;
  project: string | null;
  model: string | null;
  provider: string | null;
  capturedAt: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  estimatedCostUsd: number | null;
};

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

function formatCost(value: number | null | undefined): string {
  if (value == null || value === 0) return "$0.00";
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

function FilterSelect({
  label,
  value,
  placeholder,
  options,
  onChange,
}: {
  label: string;
  value: string;
  placeholder: string;
  options: string[];
  onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-2">
      <Label className="text-xs uppercase tracking-[0.2em] text-muted-foreground">{label}</Label>
      <Select value={value} onValueChange={(nextValue) => onChange(nextValue ?? "__all__")}>
        <SelectTrigger className="w-full justify-between">
          <SelectValue>{value === "__all__" ? placeholder : value}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__all__">All</SelectItem>
          {options.map((option) => (
            <SelectItem key={option} value={option}>
              {option}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  hint,
}: {
  icon: typeof Activity;
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <Card className="border bg-card/80 backdrop-blur">
      <CardHeader className="flex flex-row items-start justify-between">
        <div>
          <CardDescription>{label}</CardDescription>
          <CardTitle className="mt-2 text-2xl">{value}</CardTitle>
        </div>
        <Icon className="h-5 w-5 text-muted-foreground" />
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">{hint}</CardContent>
    </Card>
  );
}

function BreakdownCard({
  title,
  description,
  rows,
}: {
  title: string;
  description: string;
  rows: BreakdownRow[];
}) {
  return (
    <Card className="border bg-card/80 backdrop-blur">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {rows.length === 0 ? (
          <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
            No data for the current filters.
          </div>
        ) : (
          rows.map((row) => (
            <div key={row.label} className="flex items-center justify-between gap-3 rounded-lg border p-3">
              <div className="min-w-0">
                <p className="truncate font-medium">{row.label}</p>
                <p className="text-xs text-muted-foreground">
                  {row.sessionCount} sessions · {formatNumber(row.totalTokens)} tokens
                </p>
              </div>
              <Badge variant="secondary">{formatCost(row.totalCostUsd)}</Badge>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}

export function UsageDashboardPage() {
  const now = Date.now();
  const [filters, setFilters] = useState<DashboardFilters>({
    from: now - 30 * DAY,
    to: now,
  });
  const deferredFilters = useDeferredValue(filters);
  const dashboard = useQuery(usageApi.getDashboard, {
    ...deferredFilters,
    limit: 40,
  }) as DashboardData | null | undefined;

  const dateInputs = useMemo(
    () => ({
      from: filters.from ? new Date(filters.from).toISOString().slice(0, 10) : "",
      to: filters.to ? new Date(filters.to).toISOString().slice(0, 10) : "",
    }),
    [filters.from, filters.to]
  );

  return (
    <>
      <Authenticated>
        <div className="min-h-full bg-[radial-gradient(circle_at_top_right,_rgba(251,191,36,0.12),_transparent_28%),radial-gradient(circle_at_20%_20%,_rgba(59,130,246,0.10),_transparent_30%),linear-gradient(180deg,_transparent,_rgba(148,163,184,0.05))]">
          <div className="mx-auto max-w-7xl px-4 py-8">
            <div className="mb-8 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
              <div className="space-y-2">
                <p className="text-xs uppercase tracking-[0.3em] text-muted-foreground">Usage Explorer</p>
                <h1 className="text-3xl font-semibold tracking-tight">Filter usage by adapter, project and model</h1>
                <p className="max-w-3xl text-sm text-muted-foreground">
                  Adapters come from imported data. As soon as the CLI sends a new source, it becomes filterable here.
                </p>
              </div>
              <div className="flex items-center gap-3">
                <Link to="/dashboard/config">
                  <Button variant="outline">
                    <KeyRound className="mr-2 h-4 w-4" />
                    Open Config
                  </Button>
                </Link>
                <UserButton />
              </div>
            </div>

            {dashboard === undefined ? (
              <div className="grid gap-6">
                <div className="grid gap-4 md:grid-cols-4">
                  {[1, 2, 3, 4].map((item) => (
                    <Skeleton key={item} className="h-32 w-full" />
                  ))}
                </div>
                <Skeleton className="h-72 w-full" />
              </div>
            ) : dashboard === null ? null : (
              <div className="grid gap-6">
                <Card className="border bg-card/80 backdrop-blur">
                  <CardHeader>
                    <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
                      <div>
                        <CardTitle>Filters</CardTitle>
                        <CardDescription>
                          Combine adapter, project, model and date range however you need.
                        </CardDescription>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button variant="outline" size="sm" onClick={() => setFilters({ from: now - 7 * DAY, to: now })}>
                          Last 7 days
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => setFilters({ from: now - 30 * DAY, to: now })}>
                          Last 30 days
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => setFilters({})}>
                          Reset
                        </Button>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
                    <FilterSelect
                      label="Adapter"
                      value={filters.adapter ?? "__all__"}
                      placeholder="All adapters"
                      options={dashboard.filters.adapters}
                      onChange={(value) => setFilters((current) => ({ ...current, adapter: value === "__all__" ? undefined : value }))}
                    />
                    <FilterSelect
                      label="Project"
                      value={filters.project ?? "__all__"}
                      placeholder="All projects"
                      options={dashboard.filters.projects}
                      onChange={(value) => setFilters((current) => ({ ...current, project: value === "__all__" ? undefined : value }))}
                    />
                    <FilterSelect
                      label="Model"
                      value={filters.model ?? "__all__"}
                      placeholder="All models"
                      options={dashboard.filters.models}
                      onChange={(value) => setFilters((current) => ({ ...current, model: value === "__all__" ? undefined : value }))}
                    />
                    <div className="space-y-2">
                      <Label className="text-xs uppercase tracking-[0.2em] text-muted-foreground">From</Label>
                      <Input
                        type="date"
                        value={dateInputs.from}
                        onChange={(event) =>
                          setFilters((current) => ({
                            ...current,
                            from: event.target.value ? new Date(`${event.target.value}T00:00:00`).getTime() : undefined,
                          }))
                        }
                      />
                    </div>
                    <div className="space-y-2">
                      <Label className="text-xs uppercase tracking-[0.2em] text-muted-foreground">To</Label>
                      <Input
                        type="date"
                        value={dateInputs.to}
                        onChange={(event) =>
                          setFilters((current) => ({
                            ...current,
                            to: event.target.value ? new Date(`${event.target.value}T23:59:59`).getTime() : undefined,
                          }))
                        }
                      />
                    </div>
                  </CardContent>
                </Card>

                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
                  <StatCard
                    icon={Activity}
                    label="Total tokens"
                    value={formatNumber(dashboard.summary.totalTokens)}
                    hint={`${formatNumber(dashboard.summary.totalSessions)} sessions in this slice`}
                  />
                  <StatCard
                    icon={Sparkles}
                    label="Input / Output"
                    value={`${formatNumber(dashboard.summary.inputTokens)} / ${formatNumber(dashboard.summary.outputTokens)}`}
                    hint="Prompt-side and completion-side tokens"
                  />
                  <StatCard
                    icon={Boxes}
                    label="Cache Read / Write"
                    value={`${formatNumber(dashboard.summary.cacheReadTokens)} / ${formatNumber(dashboard.summary.cacheWriteTokens)}`}
                    hint="Preserved exactly as ingested"
                  />
                  <StatCard
                    icon={FolderKanban}
                    label="Coverage"
                    value={`${dashboard.summary.activeAdapters} adapters · ${dashboard.summary.activeProjects} projects`}
                    hint={
                      dashboard.summary.latestCapturedAt
                        ? `Latest ingestion ${formatDate(dashboard.summary.latestCapturedAt)}`
                        : "No sessions ingested yet"
                    }
                  />
                  <StatCard
                    icon={DollarSign}
                    label="Estimated Cost"
                    value={formatCost(dashboard.summary.totalCostUsd)}
                    hint="From CLI-calculated pricing via models.dev"
                  />
                </div>

                {dashboard.summary.totalSessions === 0 ? (
                  <Card className="border border-dashed bg-card/80 backdrop-blur">
                    <CardContent className="flex flex-col items-center justify-center gap-4 py-12 text-center">
                      <SearchX className="h-12 w-12 text-muted-foreground" />
                      <div>
                        <h2 className="text-xl font-semibold">No sessions match the current filters</h2>
                        <p className="mt-2 text-sm text-muted-foreground">Reset the filters or import more data from the CLI.</p>
                      </div>
                      <div className="flex gap-2">
                        <Button variant="outline" onClick={() => setFilters({})}>
                          Clear filters
                        </Button>
                        <Link to="/dashboard/config">
                          <Button>Open Config</Button>
                        </Link>
                      </div>
                    </CardContent>
                  </Card>
                ) : (
                  <>
                    <div className="grid gap-6 xl:grid-cols-4">
                      <BreakdownCard
                        title="Top adapters"
                        description="Sources ranked by cost."
                        rows={dashboard.breakdowns.adapters}
                      />
                      <BreakdownCard
                        title="Top projects"
                        description="Projects ranked by cost."
                        rows={dashboard.breakdowns.projects}
                      />
                      <BreakdownCard
                        title="Top models"
                        description="Models ranked by cost."
                        rows={dashboard.breakdowns.models}
                      />
                      <BreakdownCard
                        title="Top providers"
                        description="Providers ranked by cost."
                        rows={dashboard.breakdowns.providers}
                      />
                    </div>

                    <Card className="border bg-card/80 backdrop-blur">
                      <CardHeader className="flex flex-row items-end justify-between gap-4">
                        <div>
                          <CardTitle>Recent sessions</CardTitle>
                          <CardDescription>
                            Adapter, project, model, provider and token detail with estimated cost for the latest sessions.
                          </CardDescription>
                        </div>
                        <Badge variant="secondary">{dashboard.sessions.length} rows</Badge>
                      </CardHeader>
                      <CardContent>
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Captured</TableHead>
                              <TableHead>Adapter</TableHead>
                              <TableHead>Project</TableHead>
                              <TableHead>Model</TableHead>
                              <TableHead>Provider</TableHead>
                              <TableHead className="text-right">Input</TableHead>
                              <TableHead className="text-right">Output</TableHead>
                              <TableHead className="text-right">Cache Read</TableHead>
                              <TableHead className="text-right">Cache Write</TableHead>
                              <TableHead className="text-right">Total</TableHead>
                              <TableHead className="text-right">Est. Cost</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {dashboard.sessions.map((session) => (
                              <TableRow key={session.id}>
                                <TableCell>{formatDate(session.capturedAt)}</TableCell>
                                <TableCell>
                                  <Badge variant="outline">{session.adapter}</Badge>
                                </TableCell>
                                <TableCell>{session.project ?? "Unassigned"}</TableCell>
                                <TableCell className="max-w-72 truncate">{session.model ?? "Unknown"}</TableCell>
                                <TableCell>
                                  {session.provider ? (
                                    <Badge variant="outline">{session.provider}</Badge>
                                  ) : (
                                    <span className="text-muted-foreground">—</span>
                                  )}
                                </TableCell>
                                <TableCell className="text-right">{formatNumber(session.inputTokens)}</TableCell>
                                <TableCell className="text-right">{formatNumber(session.outputTokens)}</TableCell>
                                <TableCell className="text-right">{formatNumber(session.cacheReadTokens)}</TableCell>
                                <TableCell className="text-right">{formatNumber(session.cacheWriteTokens)}</TableCell>
                                <TableCell className="text-right font-medium">{formatNumber(session.totalTokens)}</TableCell>
                                <TableCell className="text-right text-muted-foreground">
                                  {formatCost(session.estimatedCostUsd)}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </CardContent>
                    </Card>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </Authenticated>
      <Unauthenticated>
        <div className="container mx-auto flex max-w-md flex-col items-center justify-center px-4 py-16">
          <Card>
            <CardHeader className="text-center">
              <CardTitle>Sign In Required</CardTitle>
              <CardDescription>Please sign in to access usage analytics and filters.</CardDescription>
            </CardHeader>
            <CardContent>
              <SignInButton mode="modal">
                <Button className="w-full">Sign In</Button>
              </SignInButton>
            </CardContent>
          </Card>
        </div>
      </Unauthenticated>
      <AuthLoading>
        <div className="container mx-auto flex items-center justify-center px-4 py-16">
          <div className="text-center">
            <RefreshCw className="mx-auto h-8 w-8 animate-spin text-muted-foreground" />
            <p className="mt-4 text-muted-foreground">Loading...</p>
          </div>
        </div>
      </AuthLoading>
    </>
  );
}
