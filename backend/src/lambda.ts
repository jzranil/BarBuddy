import { handle } from 'hono/aws-lambda';
import { app } from './app';
import { runDailyRollout } from './lib/rollout';
import { expireStalePayments } from './lib/payments';
import { runPendingAiComparisons } from './lib/gemini';
import { customMessage, migrateUser } from './lib/cognito';
import { preAuthentication } from './lib/loginLockout';

const http = handle(app);

// Room left after the last essay is taken for one Gemini call (60 s timeout)
// and its database writes, so a run never hits the Lambda timeout mid-essay
const AI_RUN_MARGIN_MS = 75_000;

// API Gateway requests go to Hono. EventBridge schedule rules:
//   cron(0 23 * * ? *) = 7:00 AM Asia/Manila → daily questions rollout
//   rate(1 minute) with constant input {"task":"expire-payments"} → closes
//   payment links whose 10 minutes are up
//   rate(1 minute) with constant input {"task":"ai-comparisons"} → scores
//   submitted essays waiting for an AI review (set the timeout to 5 minutes)
//   (the AI queue now runs in the Lambda telemetry-ai-parser-barbuddy,
//   src/telemetryAiParser.ts;
//   this task stays here until the schedule points at that Lambda)
// Amazon Cognito "User migration" Lambda trigger → migrateUser
// Amazon Cognito "Custom message" Lambda trigger → customMessage
// Amazon Cognito "Pre authentication" Lambda trigger → preAuthentication
export const handler = async (event: any, context: any) => {
  // Cognito user migration trigger: moves Supabase Auth accounts to Cognito
  if (typeof event?.triggerSource === 'string' && event.triggerSource.startsWith('UserMigration_')) {
    return migrateUser(event);
  }
  // Cognito custom message trigger: BarBuddy-styled emails for codes
  if (typeof event?.triggerSource === 'string' && event.triggerSource.startsWith('CustomMessage_')) {
    return customMessage(event);
  }
  // Cognito pre authentication trigger: every 3rd failed login locks the
  // account, twice as long each time (15 s, 30 s, 1 min, 2 min … up to 1 hour)
  if (event?.triggerSource === 'PreAuthentication_Authentication') {
    return preAuthentication(event);
  }
  if (event?.task === 'expire-payments') {
    return { expired: await expireStalePayments() };
  }
  if (event?.task === 'ai-comparisons') {
    return runPendingAiComparisons(Date.now() + context.getRemainingTimeInMillis() - AI_RUN_MARGIN_MS);
  }
  if (event?.source === 'aws.events' || event?.['detail-type'] === 'Scheduled Event') {
    return runDailyRollout();
  }
  return http(event, context);
};
