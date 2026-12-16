import { AlpacaPaperBroker, PaperUrlError } from "../broker/alpaca";
import { supervisorJob } from "./supervisor";
import { readEnv } from "../config";
import { GmailMailer } from "../email/transport";
import { AnthropicProvider, FallbackProvider, GeminiProvider, LlmProvider } from "../llm/client";
import { geminiFor } from "../config";
import { AlpacaNewsFetcher, EdgarFetcher, FinnhubFetcher, PrNewswireFetcher } from "../news/sources";
import { NewsFetcher } from "../news/types";
import { PostgresStore } from "../store/postgres";
import { JobContext, JobResult, logEvent } from "./context";
import { decideJob, enforceJob } from "./decide";
import { ingestJob } from "./ingest";
import { afterOpenJob, finalFlattenJob, settleJob } from "./lifecycle";
import { mailPollJob } from "./mail";
import { reportJob } from "./report";

/** Build the production context from env. Missing keys are recorded, not hidden; the paper-URL check is fatal. */
export function buildContext(env: NodeJS.ProcessEnv = process.env): JobContext {
  const e = readEnv(env);
  const store = PostgresStore.fromEnv(env);
  let broker = null;
  let brokerError: string | undefined;
  try {
    broker = AlpacaPaperBroker.fromEnv(env);
  } catch (err: any) {
    if (err instanceof PaperUrlError) throw err; // refuse to run at all
    brokerError = String(err?.message ?? err);
  }
  let mailer = null;
  let mailerError: string | undefined;
  try {
    mailer = GmailMailer.fromEnv(env);
  } catch (err: any) {
    mailerError = String(err?.message ?? err);
  }
  const fetchers: NewsFetcher[] = [];
  const fetcherErrors: { source_id: string; error: string }[] = [];
  const tryAdd = (id: string, f: () => NewsFetcher) => {
    try {
      fetchers.push(f());
    } catch (err: any) {
      fetcherErrors.push({ source_id: id, error: String(err?.message ?? err) });
    }
  };
  tryAdd("sec_edgar_8k", () => new EdgarFetcher(env.SEC_USER_AGENT ?? ""));
  tryAdd("alpaca_news", () => new AlpacaNewsFetcher(env.ALPACA_KEY_ID ?? "", env.ALPACA_SECRET_KEY ?? ""));
  let finnhub: FinnhubFetcher | null = null;
  tryAdd("finnhub", () => (finnhub = new FinnhubFetcher(env.FINNHUB_API_KEY ?? "")));
  tryAdd("rss_prnewswire", () => new PrNewswireFetcher());
  return {
    store,
    broker,
    brokerError,
    llm: buildLlm(env),
    mailer,
    mailerError,
    fetchers,
    fetcherErrors,
    finnhub,
    secUserAgent: env.SEC_USER_AGENT,
    env: e,
    now: () => new Date(),
    budgetMs: Number(env.JOB_BUDGET_MS ?? 50_000),
  };
}

export const JOBS: Record<string, (ctx: JobContext) => Promise<JobResult>> = {
  "mail-poll": (ctx) => mailPollJob(ctx, { enforce: enforceJob, report: reportJob }),
  ingest: ingestJob,
  decide: decideJob,
  report: reportJob,
  "after-open": afterOpenJob,
  "final-flatten": finalFlattenJob,
  settle: settleJob,
  enforce: enforceJob,
  // self-repair layer: re-runs whatever is missing, failed or half-done, inside each job's window (lib/jobs/supervisor.ts)
  supervisor: (ctx) => supervisorJob(ctx, (job) => runJob(job, ctx)),
};

export async function runJob(name: string, ctx: JobContext): Promise<JobResult> {
  const fn = JOBS[name];
  if (!fn) throw new Error(`unknown job ${name}`);
  const r = await fn(ctx);
  if (r.status === "failed") await logEvent(ctx, { job: name, run_key: r.run_key, step: "job_result", level: "error", output: r.error });
  return r;
}

/** Anthropic is primary; Gemini (if GEMINI_API_KEY is set) is the backup, or the only provider if Anthropic has no key. */
function buildLlm(env: NodeJS.ProcessEnv): LlmProvider | null {
  const a = env.ANTHROPIC_API_KEY ? new AnthropicProvider(env.ANTHROPIC_API_KEY) : null;
  const g = env.GEMINI_API_KEY ? new GeminiProvider(env.GEMINI_API_KEY) : null;
  // Gemini is primary (owner decision 15 Dec: the case brief names no model vendor); Anthropic is the backup.
  // LLM_PRIMARY=anthropic restores the old order without a code change.
  if (a && g) return env.LLM_PRIMARY === "anthropic" ? new FallbackProvider(a, g, (m) => geminiFor(m, env)) : new FallbackProvider(g, a, (m) => m, (m) => geminiFor(m, env));
  if (a) return a;
  if (g) return new FallbackProvider(g, { json: async () => ({ ok: false, error: "api error: no Anthropic key", inTok: 0, outTok: 0 }) }, (m) => m, (m) => geminiFor(m, env));
  return null;
}
