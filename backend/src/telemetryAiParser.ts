import { runPendingAiComparisons } from './lib/gemini';

// telemetry-ai-parser-lambda (paper Table 3.3), deployed as the Lambda
// "telemetry-ai-parser-barbuddy": the only part of BarBuddy that
// talks to Gemini. EventBridge Scheduler runs it once a minute; each run takes
// the submitted essays waiting for an AI review, asks Gemini to compare each
// one with its lawyer-approved suggested answer in the ALAC format, accepts
// the result only in that format (parseEvaluation in lib/gemini.ts) and
// records every request's tokens, latency and errors in bb_ai_usage_tbl.
//
// Build: npm --prefix backend run build:ai → backend/dist-ai/index.js, zipped
// as deploy/telemetry-ai-parser-barbuddy.zip
// Lambda settings: Node.js 24.x, handler index.handler, timeout 5 minutes.

// Room left after the last essay is taken for one Gemini call (60 s timeout)
// and its database writes, so a run never hits the Lambda timeout mid-essay
const RUN_MARGIN_MS = 75_000;

export const handler = async (_event: unknown, context: { getRemainingTimeInMillis(): number }) =>
  runPendingAiComparisons(Date.now() + context.getRemainingTimeInMillis() - RUN_MARGIN_MS);
