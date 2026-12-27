import crypto from 'crypto';

export const DIFFICULTY_TARGET = {
  beginner: 100,      // 20%
  intermediate: 150,  // 30%
  advanced: 150,      // 30%
  challenging: 100    // 20%
};

export const BLOOMS_TARGET = {
  remembering: 75,
  understanding: 100,
  applying: 125,
  analysing: 100,
  evaluating: 75,
  creating: 25
};

export const EXAM_DIFFICULTY_MIX_50 = {
  beginner: 10,
  intermediate: 15,
  advanced: 15,
  challenging: 10
};

export function normalizeQuestionHash(text) {
  return crypto
    .createHash('sha256')
    .update(String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())
    .digest('hex');
}

export function validateQuestion(q) {
  if (!q || typeof q.question_text !== 'string' || q.question_text.trim().length < 10) return false;
  if (!q.topic || String(q.topic).trim().length < 2) return false;
  if (!q.explanation || String(q.explanation).trim().length < 5) return false;
  if (!Object.hasOwn(DIFFICULTY_TARGET, q.difficulty)) return false;
  if (!Object.hasOwn(BLOOMS_TARGET, q.bloom_level)) return false;

  if (q.format === 'mcq' || !q.format) {
    if (!Array.isArray(q.options) || q.options.length !== 4) return false;
    const uniqueOpts = new Set(q.options.map((o) => String(o || '').trim().toLowerCase()));
    if (uniqueOpts.size !== 4) return false;
    if (!Number.isInteger(q.correct_index) || q.correct_index < 0 || q.correct_index > 3) return false;
  }
  return true;
}

export function selectIntelligentExam(allQuestions, attemptedIdsSet, examSize = 50) {
  const unattempted = allQuestions.filter((q) => !attemptedIdsSet.has(q.id));
  const pool = unattempted.length >= examSize ? unattempted : allQuestions;
  const used = new Set();
  const selected = [];

  if (examSize === 50) {
    for (const [diff, quota] of Object.entries(EXAM_DIFFICULTY_MIX_50)) {
      const candidates = pool
        .filter((q) => q.difficulty === diff && !used.has(q.id))
        .sort(() => Math.random() - 0.5);
      for (const c of candidates.slice(0, quota)) {
        selected.push(c);
        used.add(c.id);
      }
    }
  }

  if (selected.length < examSize) {
    const remaining = pool
      .filter((q) => !used.has(q.id))
      .sort(() => Math.random() - 0.5);
    for (const c of remaining) {
      if (selected.length >= examSize) break;
      selected.push(c);
      used.add(c.id);
    }
  }

  return selected.sort(() => Math.random() - 0.5);
}

export function getBankDashboardStats(bank, questions) {
  const topicDist = {};
  const diffDist = { beginner: 0, intermediate: 0, advanced: 0, challenging: 0 };
  const bloomDist = { remembering: 0, understanding: 0, applying: 0, analysing: 0, evaluating: 0, creating: 0 };

  for (const q of questions) {
    topicDist[q.topic] = (topicDist[q.topic] || 0) + 1;
    if (Object.hasOwn(diffDist, q.difficulty)) diffDist[q.difficulty] += 1;
    if (Object.hasOwn(bloomDist, q.bloom_level)) bloomDist[q.bloom_level] += 1;
  }

  const validated = questions.filter((q) => q.validated).length;
  const target = bank.target_count || 500;
  return {
    country: bank.country,
    curriculum: bank.curriculum,
    education_level: bank.education_level,
    subject: bank.subject,
    requiredQuestions: target,
    validatedQuestions: validated,
    remainingQuestions: Math.max(0, target - validated),
    completionPct: Math.min(100, Math.round((validated / target) * 100)),
    duplicatesRejected: bank.duplicates_rejected || 0,
    topicDistribution: topicDist,
    difficultyDistribution: diffDist,
    bloomsDistribution: bloomDist
  };
}
