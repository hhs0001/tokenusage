import { createFileRoute, Link } from "@tanstack/react-router";
import { api } from "@tokenusage/backend/convex/_generated/api";
import { useQuery } from "convex/react";
import {
  Activity,
  ArrowRight,
  BarChart3,
  BookOpen,
  Bot,
  Brain,
  CheckCircle2,
  Code2,
  Database,
  DollarSign,
  Filter,
  KeyRound,
  Layers,
  Lock,
  MessageSquareCode,
  RefreshCw,
  Settings,
  Shield,
  Terminal,
  Zap,
} from "lucide-react";

import { Badge } from "@tokenusage/ui/components/badge";
import { Button } from "@tokenusage/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@tokenusage/ui/components/card";

export const Route = createFileRoute("/")({
  component: HomeComponent,
});

const SUPPORTED_TOOLS = [
  {
    name: "Claude Code",
    description: "Anthropic's AI coding assistant",
    icon: Brain,
    badge: "Supported",
  },
  {
    name: "Codex",
    description: "OpenAI's code generation model",
    icon: Code2,
    badge: "Supported",
  },
  {
    name: "OpenCode",
    description: "Open-source AI coding assistant",
    icon: MessageSquareCode,
    badge: "Supported",
  },
  {
    name: "Droid",
    description: "Factory AI's autonomous coding agent",
    icon: Bot,
    badge: "Supported",
  },
];

const HOW_IT_WORKS = [
  {
    step: "01",
    title: "Sign up & get credentials",
    description:
      "Create an account on the dashboard. Generate an API key and note your deployment URL — these two values are all the CLI needs.",
    icon: KeyRound,
  },
  {
    step: "02",
    title: "Configure the CLI",
    description:
      "Run `tokenusage config` and paste the endpoint URL and API key. The CLI stores them locally and uses them for every future sync.",
    icon: Settings,
  },
  {
    step: "03",
    title: "Track usage automatically",
    description:
      "Run `tokenusage send` to scan local session files from your AI tools. Usage data is normalised and sent to the cloud — the dashboard shows everything.",
    icon: BarChart3,
  },
];

const FEATURES = [
  {
    icon: Layers,
    title: "Multi-tool support",
    description:
      "Track Claude Code, Codex, OpenCode and more from a single dashboard. New adapters can be added without changing the backend.",
  },
  {
    icon: Activity,
    title: "Granular token tracking",
    description:
      "Capture input, output, cache read, cache write and reasoning tokens per session — not just totals.",
  },
  {
    icon: Filter,
    title: "Powerful filters",
    description:
      "Slice usage by date range, adapter/tool, project and model. Combine any filters for pinpoint analysis.",
  },
  {
    icon: Database,
    title: "Session-level detail",
    description:
      "Every session is stored individually so you can drill into exactly when and where tokens were consumed.",
  },
  {
    icon: KeyRound,
    title: "API key management",
    description:
      "Create, rotate and revoke credentials without downtime. Each key maps to your account for automatic attribution.",
  },
  {
    icon: Shield,
    title: "Secure by design",
    description:
      "Raw secrets are never stored. Keys are hashed server-side and validated on every ingest request.",
  },
];

const TOKEN_TYPES = [
  {
    label: "Input",
    description: "Prompt-side tokens sent to the model",
    iconColor: "text-blue-400",
    borderAccent: "border-l-blue-400",
    icon: BookOpen,
  },
  {
    label: "Output",
    description: "Completion tokens returned by the model",
    iconColor: "text-emerald-400",
    borderAccent: "border-l-emerald-400",
    icon: MessageSquareCode,
  },
  {
    label: "Cache Read",
    description: "Tokens served from the prompt cache",
    iconColor: "text-amber-400",
    borderAccent: "border-l-amber-400",
    icon: Database,
  },
  {
    label: "Cache Write",
    description: "Tokens written into the prompt cache",
    iconColor: "text-orange-400",
    borderAccent: "border-l-orange-400",
    icon: RefreshCw,
  },
  {
    label: "Reasoning",
    description: "Internal chain-of-thought tokens",
    iconColor: "text-purple-400",
    borderAccent: "border-l-purple-400",
    icon: Brain,
  },
  {
    label: "Cost",
    description: "Estimated spend derived from token counts",
    iconColor: "text-rose-400",
    borderAccent: "border-l-rose-400",
    icon: DollarSign,
  },
];

function ApiStatusBadge() {
  const healthCheck = useQuery(api.healthCheck.get);

  return (
    <div className="flex items-center gap-2">
      <div
        className={`h-2 w-2 rounded-full ${
          healthCheck === "OK"
            ? "bg-green-500"
            : healthCheck === undefined
              ? "animate-pulse bg-amber-400"
              : "bg-red-500"
        }`}
      />
      <span className="text-xs text-muted-foreground">
        {healthCheck === undefined
          ? "Checking API..."
          : healthCheck === "OK"
            ? "API Connected"
            : "API Unavailable"}
      </span>
    </div>
  );
}

function HomeComponent() {
  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_top_right,_rgba(251,191,36,0.12),_transparent_28%),radial-gradient(circle_at_20%_20%,_rgba(59,130,246,0.10),_transparent_30%),linear-gradient(180deg,_transparent,_rgba(148,163,184,0.05))]">
      {/* Hero */}
      <section className="mx-auto max-w-7xl px-4 py-20 md:py-28">
        <div className="flex flex-col items-center gap-6 text-center">
          <Badge variant="outline" className="gap-1.5 px-3 py-1 text-xs tracking-widest uppercase">
            <Zap className="h-3 w-3" />
            AI Token Usage Tracker
          </Badge>

          <h1 className="max-w-3xl text-5xl font-semibold tracking-tight md:text-6xl">
            tokenusage
          </h1>

          <p className="max-w-2xl text-lg text-muted-foreground">
            A lightweight CLI that scans local session files from your AI coding tools, normalises
            the data, and ships it to a cloud dashboard — giving you full visibility into token
            consumption across every model and project.
          </p>

          <div className="mt-2 flex flex-wrap items-center justify-center gap-3">
            <Link to="/dashboard">
              <Button size="lg" className="gap-2">
                <BarChart3 className="h-4 w-4" />
                Open Dashboard
                <ArrowRight className="h-4 w-4" />
              </Button>
            </Link>
            <Link to="/dashboard/config">
              <Button size="lg" variant="outline" className="gap-2">
                <Settings className="h-4 w-4" />
                Configure CLI
              </Button>
            </Link>
          </div>

          <ApiStatusBadge />
        </div>
      </section>

      {/* How it works */}
      <section className="mx-auto max-w-7xl px-4 py-16">
        <div className="mb-10 space-y-2 text-center">
          <p className="text-xs uppercase tracking-[0.3em] text-muted-foreground">Setup</p>
          <h2 className="text-3xl font-semibold tracking-tight">How it works</h2>
          <p className="mx-auto max-w-xl text-sm text-muted-foreground">
            Three steps from sign-up to full token visibility in the dashboard.
          </p>
        </div>

        <div className="grid gap-6 md:grid-cols-3">
          {HOW_IT_WORKS.map(({ step, title, description, icon: Icon }) => (
            <Card key={step} className="relative border bg-card/80 backdrop-blur">
              <CardHeader>
                <div className="mb-3 flex items-center justify-between">
                  <span className="font-mono text-4xl font-bold text-muted-foreground/30">
                    {step}
                  </span>
                  <div className="rounded-lg border bg-muted/50 p-2">
                    <Icon className="h-5 w-5 text-muted-foreground" />
                  </div>
                </div>
                <CardTitle className="text-lg">{title}</CardTitle>
                <CardDescription className="text-sm leading-relaxed">{description}</CardDescription>
              </CardHeader>
            </Card>
          ))}
        </div>
      </section>

      {/* Supported tools */}
      <section className="mx-auto max-w-7xl px-4 py-16">
        <div className="mb-10 space-y-2 text-center">
          <p className="text-xs uppercase tracking-[0.3em] text-muted-foreground">Integrations</p>
          <h2 className="text-3xl font-semibold tracking-tight">Supported AI tools</h2>
          <p className="mx-auto max-w-xl text-sm text-muted-foreground">
            tokenusage ingests session files from the AI coding assistants you already use every day.
          </p>
        </div>

        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
          {SUPPORTED_TOOLS.map(({ name, description, icon: Icon, badge }) => (
            <Card
              key={name}
              className="flex flex-col items-center border bg-card/80 p-8 text-center backdrop-blur"
            >
              <div className="mb-4 rounded-xl border bg-muted/50 p-4">
                <Icon className="h-8 w-8 text-muted-foreground" />
              </div>
              <p className="font-semibold">{name}</p>
              <p className="mt-1 text-sm text-muted-foreground">{description}</p>
              <Badge variant="secondary" className="mt-4 gap-1">
                <CheckCircle2 className="h-3 w-3 text-green-500" />
                {badge}
              </Badge>
            </Card>
          ))}
        </div>
      </section>

      {/* Features grid */}
      <section className="mx-auto max-w-7xl px-4 py-16">
        <div className="mb-10 space-y-2 text-center">
          <p className="text-xs uppercase tracking-[0.3em] text-muted-foreground">Capabilities</p>
          <h2 className="text-3xl font-semibold tracking-tight">Everything you need</h2>
          <p className="mx-auto max-w-xl text-sm text-muted-foreground">
            From granular token breakdowns to secure key management — all in one place.
          </p>
        </div>

        <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
          {FEATURES.map(({ icon: Icon, title, description }) => (
            <Card key={title} className="border bg-card/80 backdrop-blur">
              <CardHeader>
                <div className="mb-2 flex items-center gap-3">
                  <div className="rounded-lg border bg-muted/50 p-2">
                    <Icon className="h-5 w-5 text-muted-foreground" />
                  </div>
                  <CardTitle className="text-base">{title}</CardTitle>
                </div>
                <CardDescription className="text-sm leading-relaxed">{description}</CardDescription>
              </CardHeader>
            </Card>
          ))}
        </div>
      </section>

      {/* Token granularity */}
      <section className="mx-auto max-w-7xl px-4 py-16">
        <div className="mb-10 space-y-2 text-center">
          <p className="text-xs uppercase tracking-[0.3em] text-muted-foreground">Token types</p>
          <h2 className="text-3xl font-semibold tracking-tight">Full token granularity</h2>
          <p className="mx-auto max-w-xl text-sm text-muted-foreground">
            tokenusage tracks every token category so you see exactly where compute is going, not
            just the headline number.
          </p>
        </div>

        <Card className="border bg-card/80 backdrop-blur">
          <CardContent className="p-0">
            {TOKEN_TYPES.map(({ label, description, iconColor, borderAccent, icon: Icon }, idx) => (
              <div
                key={label}
                className={`flex items-center gap-4 border-l-2 ${borderAccent} px-6 py-4 ${idx !== TOKEN_TYPES.length - 1 ? "border-b" : ""}`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${iconColor}`} />
                <div className="min-w-[100px]">
                  <p className="text-sm font-medium">{label}</p>
                </div>
                <p className="text-sm text-muted-foreground">{description}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      </section>

      {/* CTA */}
      <section className="mx-auto max-w-7xl px-4 py-20">
        <Card className="border bg-card/80 backdrop-blur">
          <CardContent className="flex flex-col items-center gap-6 py-16 text-center">
            <div className="rounded-xl border bg-muted/50 p-4">
              <Terminal className="h-10 w-10 text-muted-foreground" />
            </div>
            <div className="space-y-2">
              <p className="text-xs uppercase tracking-[0.3em] text-muted-foreground">Get started</p>
              <h2 className="text-3xl font-semibold tracking-tight">
                Ready to track your AI token usage?
              </h2>
              <p className="mx-auto max-w-lg text-sm text-muted-foreground">
                Sign up, grab an API key, point the CLI at your sessions and start visualising token
                consumption in minutes.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <Link to="/dashboard">
                <Button size="lg" className="gap-2">
                  <BarChart3 className="h-4 w-4" />
                  Go to Dashboard
                  <ArrowRight className="h-4 w-4" />
                </Button>
              </Link>
              <Link to="/dashboard/config">
                <Button size="lg" variant="outline" className="gap-2">
                  <Lock className="h-4 w-4" />
                  Manage API Keys
                </Button>
              </Link>
            </div>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
