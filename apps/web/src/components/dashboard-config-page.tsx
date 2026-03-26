import { useState } from "react";
import { SignInButton, UserButton, useUser } from "@clerk/clerk-react";
import { Link } from "@tanstack/react-router";
import { api } from "@tokenusage/backend/convex/_generated/api";
import { Authenticated, AuthLoading, Unauthenticated, useMutation, useQuery } from "convex/react";
import { env } from "@tokenusage/env/web";
import { toast } from "sonner";
import { Copy, Check, Plus, RefreshCw, Trash2, AlertTriangle, Terminal, BarChart3 } from "lucide-react";

import { Button } from "@tokenusage/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@tokenusage/ui/components/card";
import { Input } from "@tokenusage/ui/components/input";
import { Label } from "@tokenusage/ui/components/label";
import { Badge } from "@tokenusage/ui/components/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@tokenusage/ui/components/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@tokenusage/ui/components/alert-dialog";
import { Skeleton } from "@tokenusage/ui/components/skeleton";

interface ApiKeyWithSecret {
  id: string;
  prefix: string;
  label?: string;
  status: "active" | "revoked";
  createdAt: number;
  updatedAt?: number;
  secret: string;
}

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Button variant="ghost" size="icon" onClick={handleCopy} className="h-8 w-8">
      {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
    </Button>
  );
}

function ApiKeyList() {
  const apiKeys = useQuery(api.apiKeys.list);
  const rotateMutation = useMutation(api.apiKeys.rotate);
  const revokeMutation = useMutation(api.apiKeys.revoke);
  const [revokingKeyId, setRevokingKeyId] = useState<string | null>(null);
  const [rotatingKeyId, setRotatingKeyId] = useState<string | null>(null);
  const [rotatedKey, setRotatedKey] = useState<ApiKeyWithSecret | null>(null);

  if (apiKeys === null) {
    return (
      <div className="flex flex-col items-center justify-center rounded-lg border border-destructive/50 bg-destructive/5 p-8 text-center">
        <AlertTriangle className="mb-4 h-12 w-12 text-destructive" />
        <h3 className="mb-2 text-lg font-semibold">Failed to load API keys</h3>
        <p className="mb-4 text-sm text-muted-foreground">
          There was an error loading your API keys. Please try again.
        </p>
        <Button variant="outline" onClick={() => window.location.reload()}>
          Reload Page
        </Button>
      </div>
    );
  }

  const handleRotate = async (keyId: string) => {
    try {
      setRotatingKeyId(keyId);
      const result = await rotateMutation({ apiKeyId: keyId as never });
      setRotatedKey(result);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to rotate API key");
    } finally {
      setRotatingKeyId(null);
    }
  };

  const handleRevoke = async (keyId: string) => {
    try {
      setRevokingKeyId(keyId);
      await revokeMutation({ apiKeyId: keyId as never });
      toast.success("API key revoked");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to revoke API key");
    } finally {
      setRevokingKeyId(null);
    }
  };

  if (apiKeys === undefined) {
    return (
      <div className="space-y-4">
        {[1, 2].map((i) => (
          <div key={i} className="flex items-center justify-between rounded-lg border p-4">
            <div className="space-y-2">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-3 w-48" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (apiKeys.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-lg border border-dashed p-8 text-center">
        <Terminal className="mb-4 h-12 w-12 text-muted-foreground" />
        <h3 className="mb-2 text-lg font-semibold">No API keys yet</h3>
        <p className="mb-4 text-sm text-muted-foreground">
          Create an API key to connect the CLI/TUI to your account.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {apiKeys.map((key) => (
        <div key={key.id} className="flex items-center justify-between rounded-lg border p-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <code className="rounded bg-muted px-2 py-1 font-mono text-sm">{key.prefix}</code>
              <Badge variant={key.status === "active" ? "default" : "destructive"}>{key.status}</Badge>
            </div>
            {key.label ? <p className="text-sm text-muted-foreground">{key.label}</p> : null}
            <p className="text-xs text-muted-foreground">
              Created: {formatDate(key.createdAt)}
              {key.lastUsedAt ? ` • Last used: ${formatDate(key.lastUsedAt)}` : ""}
              {key.revokedAt ? ` • Revoked: ${formatDate(key.revokedAt)}` : ""}
            </p>
          </div>
          {key.status === "active" ? (
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleRotate(key.id)}
                disabled={rotatingKeyId === key.id}
              >
                {rotatingKeyId === key.id ? (
                  <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="mr-2 h-4 w-4" />
                )}
                Rotate
              </Button>
              <AlertDialog>
                <AlertDialogTrigger>
                  <Button variant="outline" size="sm" disabled={revokingKeyId === key.id}>
                    <Trash2 className="mr-2 h-4 w-4" />
                    Revoke
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Revoke API Key</AlertDialogTitle>
                    <AlertDialogDescription>
                      Any CLI using this key will stop ingesting immediately.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={() => handleRevoke(key.id)}
                      className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    >
                      Revoke Key
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          ) : null}
        </div>
      ))}

      <Dialog open={rotatedKey !== null} onOpenChange={(isOpen) => (!isOpen ? setRotatedKey(null) : undefined)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>API Key Rotated</DialogTitle>
            <DialogDescription>Copy the new secret now. It will not be shown again.</DialogDescription>
          </DialogHeader>
          <div className="py-4">
            {rotatedKey ? (
              <>
                <div className="rounded-lg bg-destructive/10 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <code className="break-all font-mono text-sm font-bold text-destructive">
                      {rotatedKey.secret}
                    </code>
                    <CopyButton text={rotatedKey.secret} />
                  </div>
                </div>
                <div className="mt-4 flex items-start gap-2 rounded-lg bg-amber-500/10 p-3">
                  <AlertTriangle className="h-5 w-5 text-amber-500" />
                  <div className="text-sm text-amber-700 dark:text-amber-400">
                    Store this key in your password manager before closing this dialog.
                  </div>
                </div>
              </>
            ) : null}
          </div>
          <DialogFooter>
            <Button onClick={() => setRotatedKey(null)} className="w-full">
              I&apos;ve saved the key
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function CreateKeyDialog() {
  const createMutation = useMutation(api.apiKeys.create);
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [creating, setCreating] = useState(false);
  const [createdKey, setCreatedKey] = useState<ApiKeyWithSecret | null>(null);

  const handleCreate = async () => {
    try {
      setCreating(true);
      const result = await createMutation({ label: label || undefined });
      setCreatedKey(result);
      toast.success("API key created");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to create API key");
    } finally {
      setCreating(false);
    }
  };

  const handleClose = () => {
    setOpen(false);
    setLabel("");
    setCreatedKey(null);
  };

  return (
    <Dialog open={open} onOpenChange={(isOpen) => (isOpen ? setOpen(true) : handleClose())}>
      <DialogTrigger>
        <Button>
          <Plus className="mr-2 h-4 w-4" />
          Create API Key
        </Button>
      </DialogTrigger>
      <DialogContent>
        {!createdKey ? (
          <>
            <DialogHeader>
              <DialogTitle>Create API Key</DialogTitle>
              <DialogDescription>Generate a new key for the CLI importer.</DialogDescription>
            </DialogHeader>
            <div className="py-4">
              <Label htmlFor="key-label">Label</Label>
              <Input
                id="key-label"
                placeholder="e.g. work-laptop"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                className="mt-2"
              />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={handleClose}>
                Cancel
              </Button>
              <Button onClick={handleCreate} disabled={creating}>
                {creating ? "Creating..." : "Create Key"}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>API Key Created</DialogTitle>
              <DialogDescription>Copy this secret now. It will not be shown again.</DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              <div className="rounded-lg bg-destructive/10 p-4">
                <div className="flex items-center justify-between gap-3">
                  <code className="break-all font-mono text-sm font-bold text-destructive">
                    {createdKey.secret}
                  </code>
                  <CopyButton text={createdKey.secret} />
                </div>
              </div>
              <div className="flex items-start gap-2 rounded-lg bg-amber-500/10 p-3">
                <AlertTriangle className="h-5 w-5 text-amber-500" />
                <div className="text-sm text-amber-700 dark:text-amber-400">
                  Save this key in a secure vault before closing.
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button onClick={handleClose} className="w-full">
                I&apos;ve saved the key
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function DataResetCard() {
  const resetSummary = useQuery(api.account.getDataResetSummary);
  const clearUsageData = useMutation(api.account.clearUsageData);
  const [open, setOpen] = useState(false);
  const [confirmValue, setConfirmValue] = useState("");
  const [isClearing, setIsClearing] = useState(false);

  const canConfirm = confirmValue.trim().toUpperCase() === "CLEAR";

  const handleClear = async () => {
    try {
      setIsClearing(true);
      const result = await clearUsageData({});
      toast.success(
        `Usage data cleared: ${result.deletedSessions} sessions, ${result.deletedEvents} events, ${result.deletedRuns} runs.`
      );
      setOpen(false);
      setConfirmValue("");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to clear account data");
    } finally {
      setIsClearing(false);
    }
  };

  return (
    <Card className="mt-6 border-destructive/40 bg-card/80 backdrop-blur">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-destructive">
          <AlertTriangle className="h-5 w-5" />
          Reset ingested data
        </CardTitle>
        <CardDescription>
          Remove usage data from this account without deleting the user or API keys.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-destructive/20 bg-destructive/5 p-3">
            <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Sessions</p>
            <p className="mt-2 text-2xl font-semibold">
              {resetSummary === undefined ? "..." : resetSummary?.usageSessionsCount ?? 0}
            </p>
          </div>
          <div className="rounded-lg border border-destructive/20 bg-destructive/5 p-3">
            <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Events</p>
            <p className="mt-2 text-2xl font-semibold">
              {resetSummary === undefined ? "..." : resetSummary?.usageEventsCount ?? 0}
            </p>
          </div>
          <div className="rounded-lg border border-destructive/20 bg-destructive/5 p-3">
            <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Runs</p>
            <p className="mt-2 text-2xl font-semibold">
              {resetSummary === undefined ? "..." : resetSummary?.ingestionRunsCount ?? 0}
            </p>
          </div>
        </div>

        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-muted-foreground">
          This permanently removes imported usage history, session details and ingestion run logs for the current
          account. API keys stay active and the account remains usable.
        </div>

        <AlertDialog
          open={open}
          onOpenChange={(nextOpen) => {
            setOpen(nextOpen);
            if (!nextOpen) {
              setConfirmValue("");
            }
          }}
        >
          <AlertDialogTrigger>
            <Button variant="destructive">Clear account data</Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Clear ingested data</AlertDialogTitle>
              <AlertDialogDescription>
                Type <code className="rounded bg-muted px-1">CLEAR</code> to confirm. This cannot be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="space-y-2">
              <Label htmlFor="clear-account-confirmation">Confirmation</Label>
              <Input
                id="clear-account-confirmation"
                placeholder="CLEAR"
                value={confirmValue}
                onChange={(e) => setConfirmValue(e.target.value)}
              />
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={isClearing}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={(event) => {
                  event.preventDefault();
                  if (!canConfirm || isClearing) {
                    return;
                  }
                  void handleClear();
                }}
                disabled={!canConfirm || isClearing}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90 disabled:pointer-events-none disabled:opacity-50"
              >
                {isClearing ? (
                  <>
                    <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                    Clearing...
                  </>
                ) : (
                  "Delete usage data"
                )}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  );
}

export function DashboardConfigPage() {
  const user = useUser();

  const deploymentUrl = env.VITE_CONVEX_URL;
  const deploymentName = deploymentUrl
    .replace(/^https?:\/\//, "")
    .replace(".convex.cloud", "")
    .replace(".convex.site", "");
  const httpActionUrl = `https://${deploymentName}.convex.site/ingest`;

  return (
    <>
      <Authenticated>
        <div className="min-h-full bg-[radial-gradient(circle_at_top_left,_rgba(98,120,255,0.08),_transparent_28%),linear-gradient(180deg,_transparent,_rgba(148,163,184,0.06))]">
          <div className="mx-auto max-w-6xl px-4 py-8">
            <div className="mb-8 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
              <div className="space-y-2">
                <p className="text-xs uppercase tracking-[0.3em] text-muted-foreground">Settings</p>
                <h1 className="text-3xl font-semibold tracking-tight">CLI connection and key management</h1>
                <p className="max-w-2xl text-sm text-muted-foreground">
                  Keep ingestion endpoints and API keys in one place. The usage explorer lives in{" "}
                  <Link to="/dashboard" className="underline underline-offset-4">
                    Dashboard
                  </Link>
                  .
                </p>
              </div>
              <div className="flex items-center gap-3">
                <Link to="/dashboard">
                  <Button variant="outline">
                    <BarChart3 className="mr-2 h-4 w-4" />
                    Open Usage
                  </Button>
                </Link>
                <UserButton />
              </div>
            </div>

            <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
              <Card className="border bg-card/80 backdrop-blur">
                <CardHeader>
                  <CardTitle>CLI ingestion endpoint</CardTitle>
                  <CardDescription>
                    Use this URL in the importer. The backend derives ownership from the API key.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div>
                    <Label className="text-muted-foreground">HTTP Action URL</Label>
                    <div className="mt-1 flex items-center gap-2">
                      <code className="flex-1 rounded bg-muted px-3 py-2 font-mono text-sm">
                        {httpActionUrl}
                      </code>
                      <CopyButton text={httpActionUrl} />
                    </div>
                  </div>
                  <div className="rounded-lg border bg-muted/40 p-4">
                    <h4 className="mb-2 font-semibold">Setup flow</h4>
                    <ol className="list-inside list-decimal space-y-1 text-sm text-muted-foreground">
                      <li>Create an API key.</li>
                      <li>Run <code className="rounded bg-muted px-1">tokenusage config</code>.</li>
                      <li>Paste the endpoint URL and the API key.</li>
                      <li>Run <code className="rounded bg-muted px-1">tokenusage send</code>.</li>
                    </ol>
                  </div>
                </CardContent>
              </Card>

              <Card className="border bg-card/80 backdrop-blur">
                <CardHeader>
                  <CardTitle>Account</CardTitle>
                  <CardDescription>Current signed-in user and ingestion ownership.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="rounded-lg border p-3">
                    <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">User</p>
                    <p className="mt-2 text-sm font-medium">{user.user?.fullName || "User"}</p>
                    <p className="text-sm text-muted-foreground">
                      {user.user?.primaryEmailAddress?.emailAddress}
                    </p>
                  </div>
                  <div className="rounded-lg border p-3 text-sm text-muted-foreground">
                    Every ingestion request is attributed from the API key, not from client-provided user fields.
                  </div>
                </CardContent>
              </Card>
            </div>

            <Card className="mt-6 border bg-card/80 backdrop-blur">
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle>API keys</CardTitle>
                  <CardDescription>Create, rotate and revoke credentials used by the importer.</CardDescription>
                </div>
                <CreateKeyDialog />
              </CardHeader>
              <CardContent>
                <ApiKeyList />
              </CardContent>
            </Card>

            <DataResetCard />
          </div>
        </div>
      </Authenticated>
      <Unauthenticated>
        <div className="container mx-auto flex max-w-md flex-col items-center justify-center px-4 py-16">
          <Card>
            <CardHeader className="text-center">
              <CardTitle>Sign In Required</CardTitle>
              <CardDescription>Please sign in to manage ingestion settings and API keys.</CardDescription>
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
