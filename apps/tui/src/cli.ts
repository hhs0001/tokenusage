#!/usr/bin/env bun
/**
 * TokenUsage CLI entry point.
 * 
 * Commands:
 * - config: Configure deployment URL and API key
 * - status: Show current configuration
 * - scan: Discover and parse sessions
 * - send: Send normalized sessions to backend
 * - db: Inspect local SQLite state
 * - smoke: Non-interactive validation/smoke test mode
 * - pricing: Show model pricing from models.dev
 */

import { configCommand, statusCommand, scanCommand, clearConfigCommand, clearCacheCommand, sendCommand, smokeCommand, dbCommand, pricingCommand } from "./commands";

const args = process.argv.slice(2);
const command = args[0];

interface ParsedArgs {
  command: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(args: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const nextArg = args[i + 1];
      
      if (nextArg && !nextArg.startsWith("-")) {
        flags[key] = nextArg;
        i++;
      } else {
        flags[key] = true;
      }
    } else if (arg.startsWith("-")) {
      const key = arg.slice(1);
      flags[key] = true;
    } else {
      positional.push(arg);
    }
  }
  
  return {
    command: positional[0] || "",
    positional: positional.slice(1),
    flags,
  };
}

function showHelp(): void {
  console.log(`
TokenUsage CLI - Track your AI token usage

Usage:
  tokenusage <command> [options]

Commands:
  config <deployment-url> <api-key>  Configure the CLI
  config                             Show current configuration
  status                             Show configuration, available adapters, and sync state
  scan [source] [mode]               Scan for sessions (default: all adapters)
  send [source] [mode]               Send sessions to backend (default: all adapters)
  pricing [model]                    Show model pricing from models.dev
  db                                 Inspect local SQLite state
  smoke                              Run non-interactive validation/smoke test
  cache-clear                        Clear session cache (sync state + scan cache), keep config
  clear                              Clear stored configuration and sync state

Claude Code modes:
  sessions             Aggregate a full Claude Code session including subagents (default)
  artifacts            Treat each root JSONL artifact separately

Options:
  --path <path>        Custom path to scan (for scan/send/smoke commands)
  --limit <n>          Limit number of sessions
  --json               Output as JSON (for scan/db commands)
  --table <name>       Inspect only one local DB table (for db command)
  --force              Send sessions even with incomplete token data
  --dry-run            Show what would be sent without sending
  --include-synced     Include already-synced sessions (skip local dedupe)
  --debug              Show problematic session IDs and paths
  --no-dry-run         Actually send sessions in smoke mode (default: dry-run)
  --provider <name>    Filter pricing by provider (for pricing command)

Examples:
  tokenusage config https://my-deployment.convex.cloud tu_live_abc123...
  tokenusage status
  tokenusage scan
  tokenusage scan --json
  tokenusage scan codex
  tokenusage scan factory-droid
  tokenusage scan opencode
  tokenusage scan kilo
  tokenusage scan --path ~/.claude/transcripts --limit 10
  tokenusage scan --include-synced
  tokenusage send
  tokenusage send codex
  tokenusage send factory-droid
  tokenusage send opencode
  tokenusage send kilo
  tokenusage send --limit 5
  tokenusage send --dry-run
  tokenusage send --include-synced
  tokenusage pricing
  tokenusage pricing claude-sonnet-4-20250514
  tokenusage pricing --provider anthropic
  tokenusage pricing --json
  tokenusage db
  tokenusage db --table sent_sessions --limit 10
  tokenusage cache-clear
  tokenusage smoke
  tokenusage smoke --no-dry-run
`);
}

async function main(): Promise<void> {
  const parsed = parseArgs(args);
  const { command, positional, flags } = parsed;

  const resolveSourceAndMode = (
    sourceArg?: string,
    modeArg?: string
  ): { sourceApp?: string; mode?: "sessions" | "artifacts" } => {
    if (sourceArg === "sessions" || sourceArg === "artifacts") {
      return {
        sourceApp: "claude-code",
        mode: sourceArg,
      };
    }

    return {
      sourceApp: sourceArg,
      mode: modeArg === "sessions" || modeArg === "artifacts" ? modeArg : undefined,
    };
  };
  
  switch (command) {
    case "config": {
      const [deploymentUrl, apiKey] = positional;
      const result = await configCommand(deploymentUrl, apiKey);
      console.log(result.message);
      process.exit(result.success ? 0 : 1);
    }
    
    case "status": {
      const result = await statusCommand();
      console.log(result.message);
      process.exit(result.success ? 0 : 1);
    }
    
    case "scan": {
      const [sourceArg, modeArg] = positional;
      const { sourceApp, mode } = resolveSourceAndMode(sourceArg, modeArg);
      const result = await scanCommand(sourceApp, {
        path: flags.path as string | undefined,
        limit: flags.limit ? parseInt(flags.limit as string, 10) : undefined,
        json: !!flags.json,
        includeSynced: !!flags["include-synced"],
        mode,
        debug: !!flags.debug,
      });
      console.log(result.message);
      process.exit(result.success ? 0 : 1);
    }
    
    case "send": {
      const [sourceArg, modeArg] = positional;
      const { sourceApp, mode } = resolveSourceAndMode(sourceArg, modeArg);
      const result = await sendCommand(sourceApp, {
        path: flags.path as string | undefined,
        limit: flags.limit ? parseInt(flags.limit as string, 10) : undefined,
        force: !!flags.force,
        dryRun: !!flags["dry-run"],
        includeSynced: !!flags["include-synced"],
        mode,
        debug: !!flags.debug,
      });
      console.log(result.message);
      if (result.result?.warnings?.length) {
        console.log("\nWarnings:");
        result.result.warnings.forEach((w) => console.log(`  ${w}`));
      }
      process.exit(result.success ? 0 : 1);
    }

    case "db": {
      const result = await dbCommand({
        table: flags.table as string | undefined,
        limit: flags.limit ? parseInt(flags.limit as string, 10) : undefined,
        json: !!flags.json,
      });
      console.log(result.message);
      process.exit(result.success ? 0 : 1);
    }
    
    case "clear": {
      const result = await clearConfigCommand();
      console.log(result.message);
      process.exit(result.success ? 0 : 1);
    }

    case "cache-clear": {
      const result = await clearCacheCommand();
      console.log(result.message);
      process.exit(result.success ? 0 : 1);
    }
    
    case "smoke": {
      const [sourceApp] = positional;
      const result = await smokeCommand({
        dryRun: flags["dry-run"] ? true : flags["no-dry-run"] ? false : true,
        sourceApp: sourceApp || "claude-code",
        path: flags.path as string | undefined,
      });
      console.log(result.message);
      process.exit(result.success ? 0 : 1);
    }
    
    case "pricing": {
      const [modelArg] = positional;
      const result = await pricingCommand({
        provider: flags.provider as string | undefined,
        model: modelArg || (flags.model as string | undefined),
        json: !!flags.json,
      });
      console.log(result.message);
      process.exit(result.success ? 0 : 1);
    }
    
    case "help":
    case "--help":
    case "-h": {
      showHelp();
      process.exit(0);
    }
    
    default: {
      if (command) {
        console.error(`Unknown command: ${command}`);
        showHelp();
        process.exit(1);
      }
      showHelp();
      process.exit(0);
    }
  }
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
