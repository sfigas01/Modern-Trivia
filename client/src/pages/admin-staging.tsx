import { useState } from 'react';
import { AdminLayout } from '@/components/admin-layout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import {
  CheckCircle,
  XCircle,
  AlertTriangle,
  Sparkles,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  ThumbsUp,
  ThumbsDown,
  Eye,
  EyeOff,
  CheckCheck,
  ShieldCheck,
  ShieldAlert,
  ExternalLink,
  BarChart3,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  HOLD_REASON_TEXT,
  NEEDS_SOURCE_CHECK_TEXT,
  NOT_CHECKED_REASON_TEXT,
  NOT_CHECKED_TEXT,
  VERIFIED_TEXT,
  stagingEvidenceStatus,
  storedHoldReasons,
} from '@shared/models/question-evidence';
import {
  REVIEW_NOTE_MAX_LENGTH,
  REVIEW_REASONS,
  REVIEW_REASON_TEXT,
  type ReviewReason,
  type TopicReasonCounts,
} from '@shared/models/review-reasons';

/** Optional reasons and note sent with a reject or a promote after a fix (STE-326). */
interface ReviewFeedbackInput {
  reasons: ReviewReason[];
  note: string;
}

/** Request body fields for the feedback, or nothing when the owner gave none. */
function feedbackBody(feedback: ReviewFeedbackInput): { reasons?: ReviewReason[]; note?: string } {
  const note = feedback.note.trim();
  return {
    ...(feedback.reasons.length > 0 ? { reasons: feedback.reasons } : {}),
    ...(note ? { note } : {}),
  };
}

const SINGLE_PILLARS = ['GlobalEh', 'FreshPrints', 'TimeCapsule', 'GreatOutdoors'] as const;
type SinglePillar = (typeof SINGLE_PILLARS)[number];
type Pillar = SinglePillar | 'Mixed';

const PILLAR_MIX: { pillar: SinglePillar; pct: number; label: string }[] = [
  { pillar: 'TimeCapsule', pct: 0.3, label: 'TimeCapsule' },
  { pillar: 'GlobalEh', pct: 0.3, label: 'GlobalEh' },
  { pillar: 'FreshPrints', pct: 0.25, label: 'FreshPrints' },
  { pillar: 'GreatOutdoors', pct: 0.15, label: 'GreatOutdoors' },
];

function allocateMixed(count: number): { pillar: SinglePillar; count: number }[] {
  const items = PILLAR_MIX.map((t) => ({
    pillar: t.pillar,
    floored: Math.floor(t.pct * count),
    remainder: (t.pct * count) % 1,
    pct: t.pct,
  }));
  let remaining = count - items.reduce((s, t) => s + t.floored, 0);
  items.sort((a, b) => b.remainder - a.remainder || b.pct - a.pct);
  for (let i = 0; i < remaining; i++) items[i].floored++;
  return items.filter((t) => t.floored > 0).map((t) => ({ pillar: t.pillar, count: t.floored }));
}

type FactCheckVerdict = 'pass' | 'flag' | 'fail';
type QASeverity = 'high' | 'medium' | 'low';

interface QAFinding {
  questionId: string;
  questionIndex: number;
  severity: QASeverity;
  rule: string;
  message: string;
}

interface FactCheck {
  verdict: FactCheckVerdict;
  confidence: number;
  reason: string;
}

/**
 * Wikipedia correctness check stored with the question (STE-306/STE-308). Every field except the
 * decision and hold reasons can reveal the answer, so they render only behind "Reveal answer".
 */
interface StoredEvidence {
  decision: 'pass' | 'hold' | 'fail';
  holdReasons: string[];
  quote?: string;
  sourceUrl?: string;
  articles?: Array<{ title: string; url: string }>;
  otherAnswers?: string[];
  suggestedAcceptedAnswers?: string[];
  reason?: string;
}

interface AIAnalysis {
  qaFindings: QAFinding[];
  factCheck: FactCheck;
  evidence?: StoredEvidence;
}

interface StagingQuestion {
  id: string;
  category: string;
  difficulty: string;
  question: string;
  answer: string;
  explanation: string;
  pillar: string;
  tags: string[];
  sourceUrl?: string;
  sourceName?: string;
  status: string;
  aiAnalysis?: AIAnalysis;
  createdAt: string;
}

function verdictIcon(verdict: FactCheckVerdict) {
  if (verdict === 'pass') return <CheckCircle className="w-4 h-4 text-green-400" />;
  if (verdict === 'fail') return <XCircle className="w-4 h-4 text-red-400" />;
  return <AlertTriangle className="w-4 h-4 text-yellow-400" />;
}

function verdictBadgeClass(verdict: FactCheckVerdict) {
  if (verdict === 'pass') return 'bg-green-500/15 text-green-300 border-green-500/30';
  if (verdict === 'fail') return 'bg-red-500/15 text-red-300 border-red-500/30';
  return 'bg-yellow-500/15 text-yellow-300 border-yellow-500/30';
}

function severityBadgeClass(severity: QASeverity) {
  if (severity === 'high') return 'bg-red-500/15 text-red-300 border-red-500/30';
  if (severity === 'medium') return 'bg-yellow-500/15 text-yellow-300 border-yellow-500/30';
  return 'bg-blue-500/15 text-blue-300 border-blue-500/30';
}

function overallHealth(q: StagingQuestion): 'clean' | 'warn' | 'fail' {
  if (!q.aiAnalysis) return 'warn';
  const { qaFindings, factCheck } = q.aiAnalysis;
  if (factCheck.verdict === 'fail' || qaFindings.some((f) => f.severity === 'high')) return 'fail';
  if (factCheck.verdict === 'flag' || qaFindings.some((f) => f.severity === 'medium'))
    return 'warn';
  return 'clean';
}

/** Spoiler-free result of the Wikipedia check, shown on every card. */
function EvidenceStatusNote({ question }: { question: StagingQuestion }) {
  const status = stagingEvidenceStatus(question.aiAnalysis);
  if (status === 'pass') {
    return (
      <p
        className="mt-2 inline-flex items-center gap-1 text-xs text-green-300"
        data-testid={`evidence-status-${question.id}`}
      >
        <ShieldCheck className="w-3.5 h-3.5" />
        {VERIFIED_TEXT}
      </p>
    );
  }
  const reasons =
    status === 'unchecked'
      ? [NOT_CHECKED_REASON_TEXT]
      : storedHoldReasons(question.aiAnalysis).map((r) => HOLD_REASON_TEXT[r]);
  return (
    <div
      className="mt-2 rounded-md border border-yellow-500/30 bg-yellow-500/10 px-2 py-1.5 text-xs text-yellow-200"
      data-testid={`evidence-status-${question.id}`}
    >
      <p className="inline-flex items-center gap-1 font-semibold">
        <ShieldAlert className="w-3.5 h-3.5" />
        {status === 'unchecked' ? NOT_CHECKED_TEXT : NEEDS_SOURCE_CHECK_TEXT}
      </p>
      {reasons.length > 0 && (
        <ul className="mt-0.5 list-disc pl-5" data-testid={`evidence-hold-reasons-${question.id}`}>
          {reasons.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
      <p className="mt-0.5 text-yellow-200/80">
        Reveal the answer and check the source before promoting, or reject it.
      </p>
    </div>
  );
}

/** Answer-bearing evidence. Rendered only after the admin reveals the answer. */
function EvidenceDetails({ question }: { question: StagingQuestion }) {
  const evidence = question.aiAnalysis?.evidence;
  if (!evidence) {
    return (
      <p
        className="text-xs text-muted-foreground italic"
        data-testid={`evidence-details-${question.id}`}
      >
        No Wikipedia evidence stored. Check a reliable source yourself.
      </p>
    );
  }
  const articles = evidence.articles ?? [];
  const otherAnswers = evidence.otherAnswers ?? [];
  const suggested = evidence.suggestedAcceptedAnswers ?? [];
  return (
    <div
      className="space-y-1.5 rounded-md border border-white/10 bg-white/5 p-2 text-xs"
      data-testid={`evidence-details-${question.id}`}
    >
      {evidence.quote ? (
        <blockquote className="border-l-2 border-white/20 pl-2 italic">
          “{evidence.quote}”
        </blockquote>
      ) : (
        <p className="text-muted-foreground italic">No supporting quote was found.</p>
      )}
      {evidence.sourceUrl && (
        <a
          href={evidence.sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-primary hover:underline"
          data-testid={`evidence-source-${question.id}`}
        >
          <ExternalLink className="w-3 h-3" /> Open the source
        </a>
      )}
      {articles.length > 0 && (
        <p>
          <span className="text-muted-foreground">Articles checked: </span>
          {articles.map((a, i) => (
            <span key={a.url}>
              {i > 0 && ', '}
              <a href={a.url} target="_blank" rel="noreferrer" className="hover:underline">
                {a.title}
              </a>
            </span>
          ))}
        </p>
      )}
      {otherAnswers.length > 0 && (
        <p>
          <span className="text-muted-foreground">Other answers the source supports: </span>
          {otherAnswers.join(', ')}
        </p>
      )}
      {suggested.length > 0 && (
        <p data-testid={`evidence-suggested-${question.id}`}>
          <span className="text-muted-foreground">Consider adding as accepted answers: </span>
          {suggested.join(', ')}
        </p>
      )}
      {evidence.reason && (
        <p>
          <span className="text-muted-foreground">Checker's note: </span>
          {evidence.reason}
        </p>
      )}
    </div>
  );
}

function QuestionCard({
  question,
  onPromote,
  onReject,
}: {
  question: StagingQuestion;
  onPromote: (
    id: string,
    sourceChecked: boolean,
    feedback: ReviewFeedbackInput
  ) => Promise<boolean>;
  onReject: (id: string, feedback: ReviewFeedbackInput) => Promise<boolean>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [answerVisible, setAnswerVisible] = useState(false);
  const [acting, setActing] = useState(false);
  // STE-326: optional one-tap reasons and note, sent with Reject or with a promote after a fix.
  const [reasons, setReasons] = useState<ReviewReason[]>([]);
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const toggleReason = (reason: ReviewReason) =>
    setReasons((prev) =>
      prev.includes(reason) ? prev.filter((r) => r !== reason) : [...prev, reason]
    );
  const hasFeedback = reasons.length > 0 || note.trim().length > 0;
  const analysis = question.aiAnalysis;
  const health = overallHealth(question);
  // STE-308: only a verified question can be promoted in one click. Anything else needs the
  // answer and evidence revealed first, and is then promoted as "source checked".
  const verified = stagingEvidenceStatus(analysis) === 'pass';
  const canPromote = verified || answerVisible;

  const handlePromote = async () => {
    setActing(true);
    if (!(await onPromote(question.id, !verified, { reasons, note }))) setActing(false);
  };
  const handleReject = async () => {
    setActing(true);
    if (!(await onReject(question.id, { reasons, note }))) setActing(false);
  };

  return (
    <Card
      className={`border bg-white/5 ${
        health === 'fail'
          ? 'border-red-500/40'
          : health === 'warn'
            ? 'border-yellow-500/30'
            : 'border-green-500/30'
      }`}
      data-testid={`card-staging-${question.id}`}
    >
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap gap-2 mb-2">
              <Badge variant="outline" className="text-xs border-white/20">
                {question.category}
              </Badge>
              <Badge variant="outline" className="text-xs border-white/20">
                {question.difficulty}
              </Badge>
              <Badge variant="outline" className="text-xs border-white/20">
                {question.pillar}
              </Badge>
              {analysis && (
                <span
                  className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border ${verdictBadgeClass(analysis.factCheck.verdict)}`}
                  data-testid={`fact-check-verdict-${question.id}`}
                >
                  {verdictIcon(analysis.factCheck.verdict)}
                  AI: {analysis.factCheck.verdict} ({analysis.factCheck.confidence}%)
                </span>
              )}
              {analysis && analysis.qaFindings.length > 0 && (
                <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border bg-white/5 border-white/20 text-muted-foreground">
                  <AlertTriangle className="w-3 h-3" />
                  {analysis.qaFindings.length} QA issue{analysis.qaFindings.length !== 1 ? 's' : ''}
                </span>
              )}
            </div>
            <p
              className="font-medium text-sm leading-snug"
              data-testid={`text-question-${question.id}`}
            >
              {question.question}
            </p>
            <EvidenceStatusNote question={question} />
            {/* Answer — hidden by default, reveal on demand */}
            <div className="mt-1.5 flex items-center gap-2">
              {answerVisible ? (
                <>
                  <p
                    className="text-sm text-primary font-semibold"
                    data-testid={`text-answer-${question.id}`}
                  >
                    {question.answer}
                  </p>
                  <button
                    onClick={() => setAnswerVisible(false)}
                    className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-0.5 transition-colors"
                    data-testid={`button-hide-answer-${question.id}`}
                  >
                    <EyeOff className="w-3 h-3" /> Hide
                  </button>
                </>
              ) : (
                <button
                  onClick={() => setAnswerVisible(true)}
                  className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors border border-white/10 rounded px-2 py-0.5"
                  data-testid={`button-reveal-answer-${question.id}`}
                >
                  <Eye className="w-3 h-3" /> Reveal answer
                </button>
              )}
            </div>
            {answerVisible && (
              <div className="mt-1.5">
                <EvidenceDetails question={question} />
              </div>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="shrink-0 text-muted-foreground hover:text-foreground"
            onClick={() => setExpanded((v) => !v)}
            title="Show QA details"
            data-testid={`button-expand-${question.id}`}
          >
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </Button>
        </div>
      </CardHeader>

      <AnimatePresence>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <CardContent className="pt-0 space-y-4 border-t border-white/10">
              <div className="pt-4">
                <p className="text-xs text-muted-foreground mb-1">Explanation</p>
                <p className="text-sm">{question.explanation}</p>
              </div>

              {analysis && (
                <>
                  <div className="p-3 rounded-lg bg-white/5 border border-white/10">
                    <p className="text-xs font-semibold text-muted-foreground mb-1 flex items-center gap-1">
                      {verdictIcon(analysis.factCheck.verdict)}
                      AI Fact-Check ({analysis.factCheck.confidence}% confidence)
                    </p>
                    <p className="text-sm">{analysis.factCheck.reason}</p>
                  </div>

                  {analysis.qaFindings.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-muted-foreground">QA Findings</p>
                      {analysis.qaFindings.map((finding, i) => (
                        <div
                          key={i}
                          className={`flex items-start gap-2 text-xs p-2 rounded-md border ${severityBadgeClass(finding.severity)}`}
                          data-testid={`qa-finding-${question.id}-${i}`}
                        >
                          <span className="font-semibold uppercase shrink-0">
                            {finding.severity}
                          </span>
                          <span>{finding.message}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {!analysis && (
                <div className="text-xs text-muted-foreground italic">
                  No QA analysis available for this question.
                </div>
              )}
            </CardContent>
          </motion.div>
        )}
      </AnimatePresence>

      <CardContent className={`pt-0 ${expanded ? '' : 'pt-0'}`}>
        <div className="space-y-2 pt-2" data-testid={`review-reasons-${question.id}`}>
          <p className="text-xs text-muted-foreground">
            What's wrong?{' '}
            <span className="opacity-70">(optional, for Reject or a promote after a fix)</span>
          </p>
          <div className="flex flex-wrap gap-1.5">
            {REVIEW_REASONS.map((reason) => {
              const selected = reasons.includes(reason);
              return (
                <button
                  key={reason}
                  type="button"
                  onClick={() => toggleReason(reason)}
                  aria-pressed={selected}
                  disabled={acting}
                  className={`text-xs px-2 py-0.5 rounded-full border transition-colors ${
                    selected
                      ? 'bg-primary/20 border-primary/60 text-foreground'
                      : 'bg-white/5 border-white/15 text-muted-foreground hover:text-foreground'
                  }`}
                  data-testid={`reason-${reason}-${question.id}`}
                >
                  {REVIEW_REASON_TEXT[reason]}
                </button>
              );
            })}
            {!noteOpen && (
              <button
                type="button"
                onClick={() => setNoteOpen(true)}
                disabled={acting}
                className="text-xs px-2 py-0.5 text-muted-foreground hover:text-foreground underline-offset-2 hover:underline"
                data-testid={`button-add-note-${question.id}`}
              >
                + Add a note
              </button>
            )}
          </div>
          {noteOpen && (
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={REVIEW_NOTE_MAX_LENGTH}
              placeholder="Note (optional)"
              className="h-8 text-xs bg-white/5 border-white/10"
              disabled={acting}
              data-testid={`input-review-note-${question.id}`}
            />
          )}
        </div>
        <div className="flex gap-2 justify-end pt-2">
          <Button
            variant="outline"
            size="sm"
            className="border-red-500/40 text-red-300 hover:bg-red-500/10"
            onClick={handleReject}
            disabled={acting}
            data-testid={`button-reject-${question.id}`}
          >
            <ThumbsDown className="w-3 h-3 mr-1" />
            Reject
          </Button>
          <Button
            size="sm"
            className="bg-green-600/80 hover:bg-green-600 text-white"
            onClick={handlePromote}
            disabled={acting || !canPromote}
            title={canPromote ? undefined : 'Reveal the answer and evidence to check the source'}
            data-testid={`button-promote-${question.id}`}
          >
            <ThumbsUp className="w-3 h-3 mr-1" />
            {!canPromote
              ? 'Reveal to check source'
              : hasFeedback
                ? verified
                  ? 'Fixed: promote'
                  : 'Source checked, fixed: promote'
                : verified
                  ? 'Promote'
                  : 'Source checked: promote'}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export default function AdminStaging() {
  const { toast } = useToast();

  const [stagingQuestions, setStagingQuestions] = useState<StagingQuestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const [genForm, setGenForm] = useState({
    topic: '',
    count: 10,
    pillar: 'Mixed' as Pillar,
  });
  const [promotingAll, setPromotingAll] = useState(false);

  const mixedBreakdown = genForm.pillar === 'Mixed' ? allocateMixed(genForm.count) : null;

  const fetchStaging = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/staging', { credentials: 'include' });
      if (!res.ok) throw new Error('Failed to fetch staging queue');
      const data = (await res.json()) as StagingQuestion[];
      setStagingQuestions(data.filter((q) => q.status === 'pending'));
      setLoaded(true);
    } catch {
      toast({
        title: 'Error',
        description: 'Could not load staging queue.',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!genForm.topic.trim()) return;
    setGenerating(true);
    try {
      const res = await fetch('/api/staging/generate', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(genForm),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(err.message || 'Generation failed');
      }
      const data = (await res.json()) as {
        count: number;
        droppedAsDuplicate?: number;
        droppedAsConflict?: number;
        droppedForReview?: number;
        droppedByCorrectnessCheck?: number;
        heldForSourceCheck?: number;
      };
      const droppedNote = data.droppedAsDuplicate
        ? ` (${data.droppedAsDuplicate} dropped as duplicate${data.droppedAsDuplicate !== 1 ? 's' : ''})`
        : '';
      const reviewNote =
        data.droppedAsConflict || data.droppedForReview
          ? ` ${data.droppedAsConflict ?? 0} withheld for conflicting answers; ${data.droppedForReview ?? 0} withheld because semantic review was uncertain.`
          : '';
      const gateNote =
        data.droppedByCorrectnessCheck || data.heldForSourceCheck
          ? ` ${data.droppedByCorrectnessCheck ?? 0} dropped because Wikipedia contradicted them; ${data.heldForSourceCheck ?? 0} need a source check.`
          : '';
      toast({
        title: 'Questions generated',
        description: `${data.count} question${data.count !== 1 ? 's' : ''} added to the review queue${droppedNote}.${reviewNote}${gateNote}`,
      });
      setGenForm((f) => ({ ...f, topic: '' }));
      await fetchStaging();
    } catch (err) {
      toast({
        title: 'Generation failed',
        description: err instanceof Error ? err.message : 'Something went wrong.',
        variant: 'destructive',
      });
    } finally {
      setGenerating(false);
    }
  };

  const handlePromote = async (
    id: string,
    sourceChecked: boolean,
    feedback: ReviewFeedbackInput
  ) => {
    try {
      const res = await fetch(`/api/staging/${id}/promote`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(sourceChecked ? { sourceChecked: true } : {}),
          ...feedbackBody(feedback),
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(err.message || 'Failed to promote question.');
      }
      setStagingQuestions((prev) => prev.filter((q) => q.id !== id));
      toast({ title: 'Promoted', description: 'Question is now live for all users.' });
      return true;
    } catch (err) {
      toast({
        title: 'Error',
        description: err instanceof Error ? err.message : 'Failed to promote question.',
        variant: 'destructive',
      });
      return false;
    }
  };

  const handleReject = async (id: string, feedback: ReviewFeedbackInput) => {
    try {
      const body = feedbackBody(feedback);
      const hasBody = Object.keys(body).length > 0;
      const res = await fetch(`/api/staging/${id}/reject`, {
        method: 'POST',
        credentials: 'include',
        ...(hasBody
          ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
          : {}),
      });
      if (!res.ok) throw new Error('Reject failed');
      setStagingQuestions((prev) => prev.filter((q) => q.id !== id));
      toast({ title: 'Rejected', description: 'Question removed from staging.' });
      return true;
    } catch {
      toast({ title: 'Error', description: 'Failed to reject question.', variant: 'destructive' });
      return false;
    }
  };

  const verifiedCount = stagingQuestions.filter(
    (q) => stagingEvidenceStatus(q.aiAnalysis) === 'pass'
  ).length;
  const needsSourceCheckCount = stagingQuestions.length - verifiedCount;

  // STE-308: promotes only verified questions; the server enforces the same rule.
  const handlePromoteAll = async () => {
    if (verifiedCount === 0) return;
    setPromotingAll(true);
    try {
      const res = await fetch('/api/staging/promote-all', {
        method: 'POST',
        credentials: 'include',
      });
      if (!res.ok) throw new Error('Promote all failed');
      const data = (await res.json()) as {
        count: number;
        ids: string[];
        skippedNeedsSourceCheck?: number;
      };
      const promotedIds = new Set(data.ids);
      setStagingQuestions((prev) => prev.filter((q) => !promotedIds.has(q.id)));
      const skipped = data.skippedNeedsSourceCheck ?? 0;
      toast({
        title: 'Verified questions approved',
        description: `${data.count} verified question${data.count !== 1 ? 's are' : ' is'} now live.${
          skipped > 0 ? ` ${skipped} still need${skipped === 1 ? 's' : ''} a source check.` : ''
        }`,
      });
    } catch {
      toast({
        title: 'Error',
        description: 'Failed to approve all questions.',
        variant: 'destructive',
      });
    } finally {
      setPromotingAll(false);
    }
  };

  // STE-326: per-topic counts of why questions were rejected or fixed. Loaded on demand.
  const [reasonSummary, setReasonSummary] = useState<TopicReasonCounts[] | null>(null);
  const [loadingReasons, setLoadingReasons] = useState(false);
  const [reasonsError, setReasonsError] = useState(false);
  const fetchReasonSummary = async () => {
    setLoadingReasons(true);
    setReasonsError(false);
    try {
      const res = await fetch('/api/staging/review-reasons', { credentials: 'include' });
      if (!res.ok) throw new Error('Failed to load review reasons');
      const data = (await res.json()) as { topics: TopicReasonCounts[] };
      setReasonSummary(data.topics);
    } catch (err) {
      console.error('Could not load review reasons:', err);
      setReasonsError(true);
    } finally {
      setLoadingReasons(false);
    }
  };

  const healthCounts = {
    clean: stagingQuestions.filter((q) => overallHealth(q) === 'clean').length,
    warn: stagingQuestions.filter((q) => overallHealth(q) === 'warn').length,
    fail: stagingQuestions.filter((q) => overallHealth(q) === 'fail').length,
  };

  return (
    <AdminLayout>
      <div className="space-y-8">
        <div>
          <h2 className="text-3xl font-bold tracking-tight">Question Staging</h2>
          <p className="text-muted-foreground">
            Generate AI questions, review QA findings, then promote or reject.
          </p>
        </div>

        {/* Generate Form */}
        <Card className="bg-white/5 border-white/10">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-primary" />
              Generate Questions
            </CardTitle>
            <CardDescription>
              Questions are audited for quality and checked against Wikipedia before staging.
              Wikipedia contradictions are dropped; unconfirmed ones need a source check.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleGenerate} className="flex flex-wrap gap-3 items-end">
              <div className="flex-1 min-w-[200px] space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Topic</label>
                <Input
                  placeholder="e.g. Canadian Hockey, Space Exploration..."
                  value={genForm.topic}
                  onChange={(e) => setGenForm((f) => ({ ...f, topic: e.target.value }))}
                  className="bg-white/5 border-white/10"
                  data-testid="input-generate-topic"
                  disabled={generating}
                />
              </div>
              <div className="w-24 space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Count</label>
                <Select
                  value={String(genForm.count)}
                  onValueChange={(v) => setGenForm((f) => ({ ...f, count: Number(v) }))}
                  disabled={generating}
                >
                  <SelectTrigger
                    className="bg-white/5 border-white/10"
                    data-testid="select-generate-count"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[3, 5, 10, 15, 20].map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        {n}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="w-48 space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Pillar</label>
                <Select
                  value={genForm.pillar}
                  onValueChange={(v) => setGenForm((f) => ({ ...f, pillar: v as Pillar }))}
                  disabled={generating}
                >
                  <SelectTrigger
                    className="bg-white/5 border-white/10"
                    data-testid="select-generate-pillar"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="Mixed">Mixed (30/30/25/15)</SelectItem>
                    <div className="my-1 border-t border-white/10" />
                    {SINGLE_PILLARS.map((p) => (
                      <SelectItem key={p} value={p}>
                        {p}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {mixedBreakdown && (
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {mixedBreakdown.map((b) => `${b.count} ${b.pillar}`).join(' · ')}
                  </p>
                )}
              </div>
              <Button
                type="submit"
                disabled={generating || !genForm.topic.trim()}
                className="shrink-0 self-start mt-[22px]"
                data-testid="button-generate-questions"
              >
                {generating ? (
                  <>
                    <RefreshCw className="w-4 h-4 mr-2 animate-spin" />
                    Generating &amp; analyzing...
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4 mr-2" />
                    Generate
                  </>
                )}
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* Staging Queue */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <h3 className="text-xl font-semibold">
                Review Queue
                {loaded && (
                  <span className="ml-2 text-sm font-normal text-muted-foreground">
                    ({stagingQuestions.length} pending)
                  </span>
                )}
              </h3>
              {loaded && stagingQuestions.length > 0 && (
                <div className="flex gap-2">
                  {healthCounts.clean > 0 && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-green-500/15 text-green-300 border border-green-500/30">
                      {healthCounts.clean} clean
                    </span>
                  )}
                  {healthCounts.warn > 0 && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-yellow-500/15 text-yellow-300 border border-yellow-500/30">
                      {healthCounts.warn} flagged
                    </span>
                  )}
                  {healthCounts.fail > 0 && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-red-500/15 text-red-300 border border-red-500/30">
                      {healthCounts.fail} failed
                    </span>
                  )}
                  <span
                    className="text-xs px-2 py-0.5 rounded-full bg-green-500/15 text-green-300 border border-green-500/30"
                    data-testid="count-verified"
                  >
                    {verifiedCount} verified
                  </span>
                  {needsSourceCheckCount > 0 && (
                    <span
                      className="text-xs px-2 py-0.5 rounded-full bg-yellow-500/15 text-yellow-300 border border-yellow-500/30"
                      data-testid="count-needs-source-check"
                    >
                      {needsSourceCheckCount} need a source check
                    </span>
                  )}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              {loaded && stagingQuestions.length > 0 && (
                <Button
                  size="sm"
                  onClick={handlePromoteAll}
                  disabled={promotingAll || loading || verifiedCount === 0}
                  title="Promotes only questions verified on Wikipedia"
                  className="bg-green-600 hover:bg-green-500 text-white border-0"
                  data-testid="button-promote-all"
                >
                  {promotingAll ? (
                    <RefreshCw className="w-4 h-4 mr-2 animate-spin" />
                  ) : (
                    <CheckCheck className="w-4 h-4 mr-2" />
                  )}
                  Promote all verified ({verifiedCount})
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={fetchStaging}
                disabled={loading}
                className="border-white/10"
                data-testid="button-refresh-staging"
              >
                <RefreshCw className={`w-4 h-4 mr-2 ${loading ? 'animate-spin' : ''}`} />
                {loaded ? 'Refresh' : 'Load Queue'}
              </Button>
            </div>
          </div>

          {!loaded && (
            <div className="text-center py-16 text-muted-foreground border-2 border-dashed border-white/10 rounded-xl">
              <Sparkles className="w-8 h-8 mx-auto mb-3 opacity-40" />
              <p>Click "Load Queue" to see pending questions, or generate new ones above.</p>
            </div>
          )}

          {loaded && stagingQuestions.length === 0 && (
            <div className="text-center py-16 text-muted-foreground border-2 border-dashed border-white/10 rounded-xl">
              <CheckCircle className="w-8 h-8 mx-auto mb-3 text-green-400 opacity-60" />
              <p>All clear — no questions pending review.</p>
            </div>
          )}

          <AnimatePresence mode="popLayout">
            {stagingQuestions.map((q) => (
              <motion.div
                key={q.id}
                layout
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95 }}
              >
                <QuestionCard question={q} onPromote={handlePromote} onReject={handleReject} />
              </motion.div>
            ))}
          </AnimatePresence>
        </div>

        {/* Review reasons by topic (STE-326) */}
        <Card className="bg-white/5 border-white/10" data-testid="card-review-reasons">
          <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2 text-lg">
                <BarChart3 className="w-5 h-5 text-primary" />
                Why questions were rejected
              </CardTitle>
              <CardDescription>
                Reasons you picked, counted per topic. Counts only: no questions, answers or notes.
              </CardDescription>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={fetchReasonSummary}
              disabled={loadingReasons}
              className="border-white/10 shrink-0"
              data-testid="button-load-review-reasons"
            >
              <RefreshCw className={`w-4 h-4 mr-2 ${loadingReasons ? 'animate-spin' : ''}`} />
              {reasonSummary ? 'Refresh' : 'Show'}
            </Button>
          </CardHeader>
          {(reasonSummary || reasonsError) && (
            <CardContent className="space-y-3">
              {reasonsError && (
                <p className="text-sm text-red-300" data-testid="review-reasons-error">
                  Could not load the reasons. Try again.
                </p>
              )}
              {reasonSummary && reasonSummary.length === 0 && (
                <p className="text-sm text-muted-foreground" data-testid="review-reasons-empty">
                  No reasons recorded yet.
                </p>
              )}
              {reasonSummary?.map((row) => {
                const rejectedReasons = REVIEW_REASONS.filter((r) => row.rejectedByReason[r] > 0);
                const fixedReasons = REVIEW_REASONS.filter((r) => row.fixedByReason[r] > 0);
                return (
                  <div
                    key={row.topic}
                    className="rounded-lg border border-white/10 p-3 text-sm"
                    data-testid={`review-reasons-topic-${row.topic}`}
                  >
                    <p className="font-semibold">
                      {row.topic}{' '}
                      <span className="font-normal text-muted-foreground">
                        · {row.rejected} rejected
                        {row.rejectedWithoutReason > 0 &&
                          ` (${row.rejectedWithoutReason} with no reason)`}
                        {row.fixed > 0 && ` · ${row.fixed} fixed`}
                      </span>
                    </p>
                    {rejectedReasons.length > 0 && (
                      <ul className="mt-1 flex flex-wrap gap-1.5">
                        {rejectedReasons.map((r) => (
                          <li
                            key={r}
                            className="text-xs px-2 py-0.5 rounded-full border border-red-500/30 bg-red-500/10 text-red-200"
                            data-testid={`review-reason-count-${row.topic}-${r}`}
                          >
                            {REVIEW_REASON_TEXT[r]}: {row.rejectedByReason[r]}
                          </li>
                        ))}
                      </ul>
                    )}
                    {fixedReasons.length > 0 && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        Fixed before promoting:{' '}
                        {fixedReasons
                          .map((r) => `${REVIEW_REASON_TEXT[r]} ${row.fixedByReason[r]}`)
                          .join(' · ')}
                      </p>
                    )}
                  </div>
                );
              })}
            </CardContent>
          )}
        </Card>
      </div>
    </AdminLayout>
  );
}
