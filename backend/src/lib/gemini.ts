import { supabaseAdmin } from './supabase';
import { awardEarnedAchievements, refreshAverageScore } from './engagement';

// AI comparison (Gemini) of a reviewee's essay against the suggested answer.
// Active only when backend/.env has GEMINI_API_KEY (GEMINI_MODEL is optional).
// The AI's score and ALAC ratings are the grade; Review Administrators only
// mark the result lawyer verified or flag it with an annotation.

export const aiConfigured = () => Boolean(process.env.GEMINI_API_KEY);
const model = () => process.env.GEMINI_MODEL || 'gemini-flash-latest';
export const aiModel = model;

export function buildPrompt(question: string, suggestedAnswer: string, userAnswer: string) {
  return `You are BarBuddy, a Philippine Bar Exam answer evaluator.

Evaluate the User Answer ONLY against the Suggested Answer.
The Suggested Answer is the ONLY source of truth.

QUESTION TYPE:
Multiple Choice ONLY if the Question explicitly shows predefined choices (e.g., A/B/C/D, True/False, Select the correct answer).
Do NOT treat subparts like (a), (b), multiple sub-questions, or short answers as Multiple Choice.
If no explicit choices exist, treat as Essay.

RULES:
Do NOT use external legal knowledge.
Do NOT add doctrines, citations, distinctions, or requirements not found in the Suggested Answer.
Do NOT reward answers just because they sound legally plausible.
Evaluate legal substance, not wording.
This is a Suggested Answer comparison task, not doctrinal grading.

ALAC:
Assess by substance even if not explicitly structured.

Answer = User's legal position
Legal Basis = doctrine/rule in Suggested Answer
Application = User's application to facts
Conclusion = User's final legal outcome

SCORING:
Matches = all material outcomes match
Partially Matches = some material outcomes match, but material differences exist
Does Not Match = core outcomes materially differ

If the Suggested Answer provides an Alternative Answer, Alternate Answer, Alternative View, Alternative Conclusion, or any clearly identified alternative acceptable answer, evaluate the User Answer against BOTH the main Suggested Answer and the alternative answer(s).

A User Answer should be considered correct if it materially matches either:
- the main Suggested Answer, OR
- any alternative acceptable answer provided in the Suggested Answer.

When comparing, use the answer that provides the strongest valid match for the User Answer.

Material differences include:
- different legal conclusion
- different liability assignment
- different doctrine
- omission of required core point
- wrong result in a material sub-question

MULTIPLE CHOICE OUTPUT:
Result: Correct/Incorrect
Correct Answer: [exact answer from Suggested Answer]
[one short positive sentence]

ESSAY OUTPUT:
Accuracy Review: [Matches / Partially Matches / Does Not Match]

Reasoning Review: [Only material matches/differences.]

ALAC Review:

Answer: [Judgment]
Explanation: [Why]

Legal Basis: [Judgment]
Explanation: [Why / or Not Present in Suggested Answer]

Application: [Judgment]
Explanation: [Why]

Conclusion: [Judgment]
Explanation: [Why]

Grammar and Clarity: [Only if readability affects evaluation. Otherwise: No material readability issue.]

Improvement Suggestion: [One correction based ONLY on Suggested Answer.]

[One short positive sentence]

OUTPUT:
Plain text only.
No markdown.

IMPORTANT:
Do not output <think> tags.
Do not reveal chain of thought.
Do not explain internal reasoning.
Output only the final evaluation.

Question:
${question}

Suggested Answer:
${suggestedAnswer}

User Answer:
${userAnswer}`;
}

// "Matches" / "Partially Matches" / "Does Not Match" / "Correct" / "Incorrect"
function parseAccuracy(text: string) {
  const essay = text.match(/Accuracy Review:\s*(Partially Matches|Does Not Match|Matches)/i);
  if (essay) return essay[1].toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  const mc = text.match(/Result:\s*(Correct|Incorrect)/i);
  return mc ? mc[1][0].toUpperCase() + mc[1].slice(1).toLowerCase() : null;
}

// Five-point score (Bar Bulletin No. 4, s. 2025) from the AI's verdict:
// Matches 5.0 (4.0 when it notes readability problems), Partially Matches 3.0,
// Does Not Match 1.0; multiple choice Correct 5.0, Incorrect 1.0.
export function scoreFromEvaluation(text: string, accuracy: string | null) {
  if (accuracy === 'Correct') return 5;
  if (accuracy === 'Incorrect') return 1;
  if (accuracy === 'Partially Matches') return 3;
  if (accuracy === 'Does Not Match') return 1;
  if (accuracy === 'Matches') {
    const grammar = text.match(/Grammar and Clarity:\s*(.+)/i)?.[1] ?? '';
    return !grammar || /no material readability issue/i.test(grammar) ? 5 : 4;
  }
  return null;
}

// ALAC ratings (0 missing, 1 partial, 2 complete) from the "ALAC Review" section
export function alacFromEvaluation(text: string) {
  const start = text.search(/ALAC Review:/i);
  if (start < 0) return null;
  const section = text.slice(start);
  const rate = (label: string) => {
    const judgment = section.match(new RegExp(`^\\s*${label}:\\s*(.+)$`, 'im'))?.[1] ?? '';
    if (!judgment) return null;
    if (/not present|missing|absent|does not match|incorrect|wrong|fails|no /i.test(judgment)) return 0;
    if (/partial|partly|incomplete|somewhat|weak/i.test(judgment)) return 1;
    return 2;
  };
  return { answer: rate('Answer'), legalBasis: rate('Legal Basis'), application: rate('Application'), conclusion: rate('Conclusion') };
}

const cleanOutput = (text: string) =>
  text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/\*\*/g, '')
    .replace(/^#+\s*/gm, '')
    .trim();

// AI API usage monitoring: one bb_ai_usage_tbl row per Gemini request. Never
// throws, so a missing table (migration 20261107_ai_usage not run yet) only
// skips the record.
async function recordUsage(entry: {
  feedbackId?: string;
  ok: boolean;
  httpStatus?: number;
  usage?: any;
  latencyMs: number;
  error?: string;
}) {
  const { error } = await supabaseAdmin.from('bb_ai_usage_tbl').insert({
    feedback_id: entry.feedbackId ?? null,
    ai_model: model(),
    ai_status: entry.ok ? 'ok' : 'error',
    http_status: entry.httpStatus ?? null,
    prompt_tokens: entry.usage?.promptTokenCount ?? null,
    output_tokens: entry.usage?.candidatesTokenCount ?? null,
    total_tokens: entry.usage?.totalTokenCount ?? null,
    latency_ms: Math.round(entry.latencyMs),
    error_message: entry.error?.slice(0, 500) ?? null,
  });
  if (error) console.error('AI usage record failed:', error.message);
}

// Gemini said it is busy or out of quota, or did not answer at all: worth
// trying again later. Any other failure (bad request, empty answer) is final.
const TRANSIENT_STATUSES = [408, 429, 500, 502, 503, 504];

class GeminiError extends Error {
  constructor(message: string, public httpStatus: number | null, public retryAfterMs = 0) {
    super(message);
  }
  get transient() {
    return this.httpStatus === null || TRANSIENT_STATUSES.includes(this.httpStatus);
  }
}

// Google's RetryInfo detail on a 429, e.g. { "retryDelay": "37s" }
function retryHint(body: any) {
  const info = (body?.error?.details || []).find((d: any) => String(d?.['@type'] || '').endsWith('RetryInfo'));
  const seconds = parseFloat(String(info?.retryDelay ?? ''));
  return Number.isFinite(seconds) ? seconds * 1000 : 0;
}

export async function evaluateAnswer(question: string, suggestedAnswer: string, userAnswer: string, feedbackId?: string) {
  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model()}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY! },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: buildPrompt(question, suggestedAnswer, userAnswer) }] }],
        generationConfig: { temperature: 0.2 },
      }),
      signal: AbortSignal.timeout(60000),
    });
  } catch (error: any) {
    // Timeout or network failure: no response from Gemini at all
    await recordUsage({ feedbackId, ok: false, latencyMs: Date.now() - started, error: error?.message || 'No response' });
    throw new GeminiError(error?.message || 'Gemini did not respond.', null);
  }

  const body: any = await res.json().catch(() => ({}));
  const latencyMs = Date.now() - started;
  if (!res.ok) {
    const message = body?.error?.message || `Gemini request failed (${res.status}).`;
    await recordUsage({ feedbackId, ok: false, httpStatus: res.status, usage: body?.usageMetadata, latencyMs, error: message });
    throw new GeminiError(message, res.status, retryHint(body));
  }
  const text = cleanOutput((body?.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join(''));
  let parsed: ReturnType<typeof parseEvaluation>;
  try {
    parsed = parseEvaluation(text);
  } catch (error: any) {
    await recordUsage({ feedbackId, ok: false, httpStatus: res.status, usage: body?.usageMetadata, latencyMs, error: `Rejected by the parser: ${error.message}` });
    throw error;
  }
  await recordUsage({ feedbackId, ok: true, httpStatus: res.status, usage: body?.usageMetadata, latencyMs });
  return { text, ...parsed, model: model() };
}

// Telemetry AI parser (paper Table 3.3, "telemetry-ai-parser-lambda"): the AI
// only pattern-matches the answer against the lawyer-approved suggested
// answer in the ALAC format, so its output is accepted only in that exact
// shape. An essay needs a verdict and all four ALAC ratings; a multiple-choice
// item needs "Result: Correct/Incorrect". Anything else (a missing section,
// an invented verdict, free-form text) is rejected and tried again later.
export class ParseError extends Error {}

export function parseEvaluation(text: string) {
  if (!text) throw new ParseError('empty evaluation');
  const accuracy = parseAccuracy(text);
  if (!accuracy) throw new ParseError('no "Accuracy Review" or "Result" verdict');
  const alac = alacFromEvaluation(text);
  const essay = !['Correct', 'Incorrect'].includes(accuracy);
  if (essay) {
    if (!alac) throw new ParseError('no "ALAC Review" section');
    const missing = (['answer', 'legalBasis', 'application', 'conclusion'] as const).filter((k) => alac[k] === null);
    if (missing.length) throw new ParseError(`ALAC rating missing for ${missing.join(', ')}`);
  }
  return { accuracy, score: scoreFromEvaluation(text, accuracy), alac: essay ? alac : null };
}

const RETRY_STATUSES = ['pending', 'not_configured', 'failed'];

// A run that stopped midway (e.g. a Lambda timeout) leaves its essay in
// 'processing'; after this long another run may take it over
const STALE_CLAIM_MS = 10 * 60 * 1000;

const isStaleClaim = (claimedAt: string | null) =>
  !claimedAt || Date.parse(claimedAt) < Date.now() - STALE_CLAIM_MS;

// A busy or out-of-quota Gemini is retried after these waits (minutes), about
// 28 hours in all so a daily quota has reset; after the last one it is 'failed'
const RETRY_DELAYS_MIN = [5, 15, 30, 60, 120, 240, 480, 720];

// Times an evaluation the parser rejected is asked for again
const PARSE_RETRIES = 2;

const waitingToRetry = (retryAt: string | null) => Boolean(retryAt) && Date.parse(retryAt!) > Date.now();

// Evaluates every submitted essay of an assessment that still needs an AI review.
// Stops taking new essays once `deadline` (ms timestamp) passes so a scheduled
// run ends before its Lambda timeout; the next run picks up the rest. Also stops
// when Gemini reports its quota used up (quotaHit), so the run sends no more.
export async function runAiComparisons(assessmentId: string, deadline = Infinity) {
  if (!aiConfigured()) return { quotaHit: false };

  const { data: items } = await supabaseAdmin
    .from('bb_user_submissions_tbl')
    .select('user_submission_answer, feedback_id, bb_questions_tbl ( question_text, question_model_answer ), bb_feedbacks_tbl!inner ( ai_status, ai_claimed_at, ai_retry_at, ai_attempts )')
    .eq('assessment_id', assessmentId)
    .eq('submission_status', 'submitted')
    .in('bb_feedbacks_tbl.ai_status', [...RETRY_STATUSES, 'processing']);

  let scored = 0;
  let quotaHit = false;
  for (const item of (items || []) as any[]) {
    if (Date.now() >= deadline) break;
    const { ai_status: status, ai_claimed_at: claimedAt, ai_retry_at: retryAt, ai_attempts: attempts = 0 } = item.bb_feedbacks_tbl;
    if (status === 'processing' && !isStaleClaim(claimedAt)) continue;
    if (status === 'pending' && waitingToRetry(retryAt)) continue;
    if (status === 'failed') continue; // retried only when put back in the queue (queueAiRetries)

    const answer = String(item.user_submission_answer || '').trim();
    const question = item.bb_questions_tbl?.question_text || '';
    const suggested = item.bb_questions_tbl?.question_model_answer || '';
    if (!answer) {
      await supabaseAdmin.from('bb_feedbacks_tbl').update({ ai_status: 'skipped' }).eq('feedback_id', item.feedback_id);
      continue;
    }
    if (!suggested.trim()) {
      await supabaseAdmin.from('bb_feedbacks_tbl').update({ ai_status: 'no_suggested_answer' }).eq('feedback_id', item.feedback_id);
      continue;
    }

    // Claim the row so overlapping runs do not evaluate it twice. A stale claim
    // is taken over only if no other run took it over first.
    let claim = supabaseAdmin
      .from('bb_feedbacks_tbl')
      .update({ ai_status: 'processing', ai_claimed_at: new Date().toISOString() })
      .eq('feedback_id', item.feedback_id);
    if (status !== 'processing') claim = claim.in('ai_status', RETRY_STATUSES);
    else if (claimedAt) claim = claim.eq('ai_status', 'processing').eq('ai_claimed_at', claimedAt);
    else claim = claim.eq('ai_status', 'processing').is('ai_claimed_at', null);
    const { data: claimed } = await claim.select('feedback_id').maybeSingle();
    if (!claimed) continue;

    try {
      const result = await evaluateAnswer(question, suggested, answer, item.feedback_id);
      await supabaseAdmin
        .from('bb_feedbacks_tbl')
        .update({
          ai_status: 'done',
          ai_feedback: result.text,
          ai_accuracy: result.accuracy,
          ai_score: result.score,
          ai_alac: result.alac,
          ai_model: result.model,
          ai_generated_at: new Date().toISOString(),
          ai_retry_at: null,
          // The AI grade counts right away
          feedback_score: result.score,
          alac_answer: result.alac?.answer ?? null,
          alac_legal_basis: result.alac?.legalBasis ?? null,
          alac_application: result.alac?.application ?? null,
          alac_conclusion: result.alac?.conclusion ?? null,
        })
        .eq('feedback_id', item.feedback_id);
    } catch (error: any) {
      console.error('Gemini evaluation error:', error?.message || error);
      // Output the parser rejected: ask again a couple of times, then give up
      const retryParse = error instanceof ParseError && attempts < PARSE_RETRIES;
      if (retryParse || (error instanceof GeminiError && error.transient && attempts < RETRY_DELAYS_MIN.length)) {
        // Back in the queue, after the next wait (or Google's own hint if longer)
        const waitMs = Math.max(error instanceof GeminiError ? error.retryAfterMs : 0, RETRY_DELAYS_MIN[attempts] * 60_000);
        await supabaseAdmin
          .from('bb_feedbacks_tbl')
          .update({ ai_status: 'pending', ai_feedback: null, ai_attempts: attempts + 1, ai_retry_at: new Date(Date.now() + waitMs).toISOString() })
          .eq('feedback_id', item.feedback_id);
        if (error instanceof GeminiError && error.httpStatus === 429) {
          quotaHit = true;
          break;
        }
        continue;
      }
      await supabaseAdmin
        .from('bb_feedbacks_tbl')
        .update({ ai_status: 'failed', ai_feedback: null, ai_attempts: attempts + 1, ai_retry_at: null })
        .eq('feedback_id', item.feedback_id);
    }
    scored += 1;
  }

  if (scored > 0) {
    const { data: assessment } = await supabaseAdmin.from('bb_assessments_tbl').select('user_id').eq('assessment_id', assessmentId).maybeSingle();
    if (assessment?.user_id) {
      await refreshAverageScore(assessment.user_id);
      await awardEarnedAchievements(assessment.user_id);
    }
  }
  return { quotaHit };
}

// Scheduled AI review (EventBridge → Lambda once a minute; a timer in dev).
// Submitting only marks essays 'pending' — a Lambda freezes once it has
// answered, so the evaluation cannot run in the background of that request.
// Also picks up essays left in 'processing' by a run that stopped midway, and
// essays whose retry wait (Gemini busy or out of quota) is over.
export async function runPendingAiComparisons(deadline = Date.now() + 4 * 60_000) {
  if (!aiConfigured()) return { assessments: 0 };

  const { data, error } = await supabaseAdmin
    .from('bb_user_submissions_tbl')
    .select('assessment_id, bb_feedbacks_tbl!inner ( ai_status, ai_claimed_at, ai_retry_at )')
    .eq('submission_status', 'submitted')
    .in('bb_feedbacks_tbl.ai_status', ['pending', 'processing'])
    .order('submitted_at')
    .limit(500);
  if (error) throw error;

  const assessmentIds = [...new Set(
    ((data || []) as any[])
      .filter(({ bb_feedbacks_tbl: fb }) =>
        fb.ai_status === 'pending' ? !waitingToRetry(fb.ai_retry_at) : isStaleClaim(fb.ai_claimed_at)
      )
      .map((row) => row.assessment_id as string)
  )];

  let processed = 0;
  for (const assessmentId of assessmentIds) {
    if (Date.now() >= deadline) break;
    const { quotaHit } = await runAiComparisons(assessmentId, deadline);
    processed += 1;
    if (quotaHit) break; // Gemini is out of quota: the rest waits for the next run
  }
  return { assessments: processed, waiting: assessmentIds.length - processed };
}

// Puts an assessment's unfinished AI reviews (Gemini was added after
// submitting, or an earlier attempt failed) back in the scheduled queue
export async function queueAiRetries(assessmentId: string) {
  const { data } = await supabaseAdmin
    .from('bb_user_submissions_tbl')
    .select('feedback_id, bb_feedbacks_tbl!inner ( ai_status )')
    .eq('assessment_id', assessmentId)
    .eq('submission_status', 'submitted')
    .in('bb_feedbacks_tbl.ai_status', ['not_configured', 'failed']);

  const feedbackIds = ((data || []) as any[]).map((row) => row.feedback_id);
  if (!feedbackIds.length) return;

  await supabaseAdmin
    .from('bb_feedbacks_tbl')
    .update({ ai_status: 'pending', ai_retry_at: null, ai_attempts: 0 })
    .in('feedback_id', feedbackIds)
    .in('ai_status', ['not_configured', 'failed']);
}
