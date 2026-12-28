/**
 * SMART TEACHER AND STUDENT ASSISTANCE
 * Central Educational Knowledge & RAG Engine Service (knowledgeEngineService.js)
 *
 * Non-destructive backend module that unifies curriculum retrieval across:
 * - Nursery 1-2, KG 1-2, Basic 1-9 (CCP & BECE), SHS 1-3 / SHTS 1-3
 * - TVET Education and Training (NTVETQF / CTVET)
 * - STEM and Innovation Centre
 *
 * Never mixes unrelated curricula or fabricates official indicator codes.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const VALID_CONTENT_LABELS = new Set([
  'official_curriculum_material',
  'verified_educational_resource',
  'ai_generated_lesson',
  'teacher_reviewed_lesson',
  'supplementary_learning_material'
]);

export function loadCurriculumCatalog(customPath) {
  const catalogPath = customPath || path.join(__dirname, 'ghana_basic_curriculum_db.json');
  const raw = fs.readFileSync(catalogPath, 'utf-8');
  return JSON.parse(raw);
}

function norm(str) {
  return String(str || '').trim().toLowerCase();
}

/**
 * Retrieve strictly scoped curriculum context without sending the entire database to Gemini.
 */
export function retrieveKnowledgeContext(catalog, query = {}) {
  const {
    country = 'Ghana',
    pathway = 'academic', // 'academic' | 'tvet' | 'stem'
    level = '',
    className = '',
    subject = '',
    topic = ''
  } = query;

  const qCountry = norm(country);
  const qPathway = norm(pathway);
  const qLevel = norm(level);
  const qClass = norm(className);
  const qSubject = norm(subject);
  const qTopic = norm(topic);

  // Never mix countries silently
  if (qCountry !== norm(catalog.country || 'Ghana') && qPathway === 'academic') {
    return {
      found: false,
      country,
      pathway,
      curriculum: `${country} Curriculum (not yet loaded in local catalog)`,
      content_label: 'supplementary_learning_material',
      verification_status: 'pending_external_source',
      matches: [],
      note: 'Local catalog currently contains Ghana only. Retrieve from Supabase educational_resources or authorised external sources.'
    };
  }

  // TVET Pathway retrieval
  if (qPathway === 'tvet' || qLevel.includes('tvet') || qClass.includes('np ') || qClass.includes('nc ')) {
    const tvet = catalog.tvet_pathway || {};
    const matchedTrades = [];
    for (const [category, trades] of Object.entries(tvet.trade_categories || {})) {
      for (const trade of trades) {
        if (
          !qSubject ||
          norm(trade).includes(qSubject) ||
          qSubject.includes(norm(trade)) ||
          norm(category).includes(qSubject)
        ) {
          matchedTrades.push({ category, trade });
        }
      }
    }
    const workshopTasks =
      (tvet.practical_workshop_examples &&
        Object.entries(tvet.practical_workshop_examples).find(([k]) =>
          norm(k).includes(qSubject) || qSubject.includes(norm(k))
        )?.[1]) ||
      [];

    return {
      found: matchedTrades.length > 0,
      country: 'Ghana',
      pathway: 'tvet',
      curriculum: 'Ghana TVET / NTVETQF (CTVET)',
      content_label: 'supplementary_learning_material',
      verification_status: tvet.verification_status || 'suggested_catalogue',
      qualification_levels: tvet.qualification_levels || [],
      foundational_subjects: tvet.foundational_subjects || [],
      cbt_schema: tvet.cbt_unit_schema || {},
      practical_workshop_tasks: workshopTasks,
      matches: matchedTrades.slice(0, 15),
      disclaimer: tvet.disclaimer || ''
    };
  }

  // STEM & Innovation Centre retrieval
  if (qPathway === 'stem' || qLevel.includes('stem')) {
    const stem = catalog.stem_innovation_centre || {};
    const domainMatches = [];
    for (const [domain, topics] of Object.entries(stem.science_domains || {})) {
      const filtered = topics.filter((t) => !qTopic || norm(t).includes(qTopic) || qTopic.includes(norm(t)));
      if ((!qSubject || norm(domain).includes(qSubject)) && filtered.length) {
        domainMatches.push({ domain, topics: filtered });
      }
    }
    return {
      found: true,
      country,
      pathway: 'stem',
      curriculum: 'STEM and Innovation Centre',
      content_label: 'supplementary_learning_material',
      verification_status: stem.verification_status || 'suggested_catalogue',
      matches: domainMatches,
      safety_note: stem.safety_note || ''
    };
  }

  // Academic Pathway (Nursery -> KG -> Basic 1-9 -> SHS 1-3 / SHTS 1-3)
  const matches = [];
  for (const [phaseName, phaseData] of Object.entries(catalog.phases || {})) {
    if (!phaseData || typeof phaseData !== 'object') continue;
    const rawClasses = Array.isArray(phaseData.classes) ? phaseData.classes : [];
    const classMatch =
      !qClass ||
      rawClasses.some((c) => {
        const label = typeof c === 'string' ? c : (c?.name || '');
        const aliases = typeof c === 'object' && Array.isArray(c?.aliases) ? c.aliases : [];
        return (
          norm(label).includes(qClass) ||
          qClass.includes(norm(label)) ||
          aliases.some((a) => norm(a).includes(qClass) || qClass.includes(norm(a)))
        );
      }) ||
      norm(phaseName).includes(qClass);
    if (!classMatch) continue;

    const subjectsObj = phaseData.subjects || {};
    for (const [subjName, subjData] of Object.entries(subjectsObj)) {
      if (qSubject && !norm(subjName).includes(qSubject) && !qSubject.includes(norm(subjName))) {
        continue;
      }
      const rawTopics = Array.isArray(subjData)
        ? subjData
        : Array.isArray(subjData?.topics)
        ? subjData.topics
        : [];
      const matchedTopics = rawTopics.filter(
        (t) => !qTopic || norm(t).includes(qTopic) || qTopic.includes(norm(t))
      );
      matches.push({
        phase: phaseName,
        classes: rawClasses.map((c) => (typeof c === 'string' ? c : c?.name || '')),
        subject: subjName,
        topics: matchedTopics.length ? matchedTopics : rawTopics.slice(0, 12),
        verification_status: phaseData.verification_status || 'suggested_catalogue'
      });
    }
  }

  return {
    found: matches.length > 0,
    country: 'Ghana',
    pathway: 'academic',
    curriculum: catalog.curriculum_authority || 'NaCCA',
    content_label: 'supplementary_learning_material',
    verification_status: 'suggested_catalogue',
    matches: matches.slice(0, 10),
    note: catalog.note || ''
  };
}

/**
 * Build a strictly scoped RAG prompt for Gemini without dumping the full database.
 */
export function buildRagPrompt(taskType, context, request = {}) {
  const { audience = 'student', topic = '', question = '', className = '' } = request;

  // Enforce level check for Nick AI Tutor when learner omits level/class
  if (taskType === 'tutor' && !className && !context.matches?.length) {
    return {
      needsClarification: true,
      message: 'Please tell me your class, grade, or qualification level (e.g., Basic 7, SHS 2, TVET NC I) so I can teach this at the right depth.'
    };
  }

  const contextJson = JSON.stringify(context, null, 2);

  if (taskType === 'lesson_notes') {
    return {
      needsClarification: false,
      prompt: `You are Nick AI Tutor inside SMART TEACHER AND STUDENT ASSISTANCE.
Generate comprehensive ${audience.toUpperCase()} lesson notes using ONLY the scoped curriculum context below.
Do NOT invent official NaCCA/CTVET indicator codes or textbook page numbers. Label unverified material as AI-generated supplementary lesson notes.

Include all sections:
1. Subject, Class/Qualification, Topic, Subtopic, Duration
2. Introduction & Previous Knowledge
3. Learning Objectives & Key Vocabulary
4. Detailed Explanations & Step-by-Step Teaching
5. Examples & Worked Examples
6. Real-life Applications & Class Activities
7. Exercises, Assessment Questions & Answers
8. Summary, Homework & References

Requested Topic: ${topic || question}
Scoped Curriculum Context:
${contextJson}`
    };
  }

  if (taskType === 'lesson_plan') {
    return {
      needsClarification: false,
      prompt: `You are Nick AI Tutor. Generate a complete, printable professional Lesson Plan for Ghana/international teachers using ONLY the scoped curriculum context below.
Include: School/Teacher placeholders, Subject, Class, Date/Duration, Week/Term, Topic/Subtopic, Strand/Sub-strand (mark unverified if absent), Curriculum Standards, Learning Indicators, Specific Objectives, Teaching & Learning Materials, Previous Knowledge, Introduction, Lesson Development (Teacher & Learner Activities), Assessment, Differentiated Instruction, Teaching Strategies, Conclusion, Reflection & Evaluation, References.

Requested Topic: ${topic || question}
Scoped Curriculum Context:
${contextJson}`
    };
  }

  if (taskType === 'tvet_competency') {
    return {
      needsClarification: false,
      prompt: `You are Nick AI TVET Tutor. Generate both:
1. Trade-specific theory notes (safe, level-appropriate)
2. Practical Competency-Based Training (CBT) exercise with tools/materials, workshop safety rules, step-by-step demonstration, assessment rubric (Competent / Not Yet Competent / Requires Further Practice), and remedial activities.
Never claim completion grants an official CTVET qualification. Require supervision for hazardous electrical, mechanical, chemical, or construction tasks.

Requested Trade / Topic: ${topic || question}
Scoped TVET Context:
${contextJson}`
    };
  }

  return {
    needsClarification: false,
    prompt: `You are Nick AI Tutor. Teach the learner thoroughly at their selected class/qualification level using the scoped context below. Provide step-by-step explanations, worked examples, misconceptions to avoid, practice questions, and next-topic guidance.

Learner Question: ${question || topic}
Scoped Context:
${contextJson}`
  };
}

/**
 * Generate a live coverage report directly from the central curriculum catalog.
 */
export function getCatalogCoverageSummary(catalog) {
  const phases = Object.keys(catalog.phases || {});
  let totalClasses = 0;
  let totalSubjects = 0;
  for (const phaseData of Object.values(catalog.phases || {})) {
    if (!phaseData || typeof phaseData !== 'object') continue;
    if (Array.isArray(phaseData.classes)) {
      totalClasses += phaseData.classes.length;
    }
    if (phaseData.subjects && typeof phaseData.subjects === 'object') {
      totalSubjects += Object.keys(phaseData.subjects).length;
    }
  }
  const tvetTrades = Object.values(catalog.tvet_pathway?.trade_categories || {}).reduce(
    (sum, arr) => sum + arr.length,
    0
  );
  return {
    country: catalog.country || 'Ghana',
    academic_phases: phases.length,
    academic_classes: totalClasses,
    academic_subject_entries: totalSubjects,
    tvet_qualification_levels: (catalog.tvet_pathway?.qualification_levels || []).length,
    tvet_trades: tvetTrades,
    stem_dashboard_sections: (catalog.stem_innovation_centre?.dashboard_sections || []).length,
    verification_status: 'suggested_catalogue'
  };
}


// ============================================================================
// 78-Batch Curriculum Knowledge Base Loader & RAG Retrieval (Added cleanly)
// ============================================================================

const LEVEL_ALIASES = {
  nursery: ['nursery', 'nursery 1', 'nursery 2', 'ece', 'early childhood'],
  kg: ['kg', 'kg1', 'kg2', 'kg 1', 'kg 2', 'kindergarten', 'ece'],
  primary: ['primary', 'basic 1', 'basic 2', 'basic 3', 'basic 4', 'basic 5', 'basic 6', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6'],
  jhs: ['jhs', 'jhs 1', 'jhs 2', 'jhs 3', 'basic 7', 'basic 8', 'basic 9', 'bece', 'b7', 'b8', 'b9'],
  shs: ['shs', 'shs 1', 'shs 2', 'shs 3', 'shts', 'wassce', 'stem', 'year 1', 'year 2', 'year 3']
};

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'when', 'where',
  'how', 'why', 'who', 'can', 'you', 'give', 'me', 'tell', 'about', 'explain',
  'please', 'help', 'notes', 'note', 'lesson', 'plan', 'write', 'make', 'show',
  'need', 'want', 'some', 'are', 'was', 'were', 'have', 'has', 'had', 'not',
  'but', 'your', 'our', 'their', 'into', 'onto', 'over', 'under', 'class', 'topic'
]);

function tokenize(text) {
  return norm(text)
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

function detectLevelBucket(levelText) {
  const l = norm(levelText);
  if (!l) return '';
  for (const [bucket, aliases] of Object.entries(LEVEL_ALIASES)) {
    if (aliases.some((a) => l.includes(a))) return bucket;
  }
  return '';
}

/**
 * Load all knowledge_*.json batch files from candidate directories.
 */
export function loadKnowledgeBatches(customDir) {
  const candidates = [
    customDir,
    __dirname,
    path.join(__dirname, '..'),
    process.cwd(),
    path.join(process.cwd(), '..')
  ].filter(Boolean);

  let foundDir = null;
  let batchFiles = [];
  for (const dir of candidates) {
    try {
      if (!fs.existsSync(dir)) continue;
      const files = fs
        .readdirSync(dir)
        .filter((f) => f.startsWith('knowledge_') && f.endsWith('.json') && !f.includes('schema'))
        .sort();
      if (files.length > 0) {
        foundDir = dir;
        batchFiles = files;
        break;
      }
    } catch {
      // skip unreadable directory
    }
  }

  const batches = [];
  const topicIndex = [];

  if (!foundDir) {
    return { loaded: false, source_dir: null, batches: [], topicIndex: [], total_batches: 0, total_topics: 0 };
  }

  for (const file of batchFiles) {
    try {
      const fullPath = path.join(foundDir, file);
      const data = JSON.parse(fs.readFileSync(fullPath, 'utf-8'));
      const batchId = data.batch_id || file.replace('.json', '');
      const subject = data.subject || 'General';
      const level = data.level || '';
      const curriculum = data.curriculum || '';
      const levelBucket = detectLevelBucket(`${level} ${subject} ${file}`);
      const batchVisuals = Array.isArray(data.visual_aid_references) ? data.visual_aid_references : [];
      const topics = Array.isArray(data.topics) ? data.topics : [];
      const practiceQuestions = Array.isArray(data.practice_questions) ? data.practice_questions : [];

      batches.push({
        batch_id: batchId,
        file,
        subject,
        level,
        level_bucket: levelBucket,
        curriculum,
        topics_count: topics.length,
        questions_count: practiceQuestions.length,
        has_visual_aids: batchVisuals.length > 0 || topics.some((t) => Array.isArray(t.visual_aid_references) && t.visual_aid_references.length > 0)
      });

      for (const t of topics) {
        const title = t.title || t.topic || t.name || 'Untitled Topic';
        const subtopic = t.subtopic || t.sub_topic || t.strand || '';
        const notes = t.notes || t.content || t.detailed_notes || t.summary || t.teacher_guide || '';
        const searchBlob = norm(
          [
            subject,
            level,
            curriculum,
            title,
            subtopic,
            typeof notes === 'string' ? notes.slice(0, 600) : JSON.stringify(notes).slice(0, 600)
          ].join(' ')
        );
        topicIndex.push({
          batch_id: batchId,
          file,
          subject,
          level,
          level_bucket: levelBucket,
          curriculum,
          title,
          subtopic,
          notes,
          examples: t.examples || [],
          exercises: t.exercises || t.class_exercise || t.activities || [],
          homework: t.homework || t.home_work || null,
          project_work: t.project_work || t.project || null,
          group_work: t.group_work || null,
          visual_aid_references: Array.isArray(t.visual_aid_references) ? t.visual_aid_references : batchVisuals,
          expanded_teacher_script: t.expanded_teacher_script || null,
          practice_questions: practiceQuestions.slice(0, 5),
          searchBlob
        });
      }
    } catch {
      // gracefully skip malformed batch file without crashing server
    }
  }

  return {
    loaded: true,
    source_dir: foundDir,
    batches,
    topicIndex,
    total_batches: batches.length,
    total_topics: topicIndex.length
  };
}

/**
 * Search indexed curriculum batches by question, subject, level, topic, and keywords.
 */
export function searchKnowledgeBatches(kb, query = {}, limit = 3) {
  if (!kb || !kb.loaded || !Array.isArray(kb.topicIndex) || kb.topicIndex.length === 0) {
    return { found: false, matches: [], total_batches: kb?.total_batches || 0 };
  }

  const qText = [query.question, query.q, query.topic, query.subtopic, query.keywords].filter(Boolean).join(' ');
  const qTokens = tokenize(qText);
  const qSubject = norm(query.subject);
  const qLevel = norm(query.level);
  const qBucket = detectLevelBucket(`${query.level || ''} ${qText}`);
  const qTopic = norm(query.topic);

  if (qTokens.length === 0 && !qSubject && !qLevel && !qTopic) {
    return { found: false, matches: [], total_batches: kb.total_batches };
  }

  const scored = [];
  for (const item of kb.topicIndex) {
    let score = 0;

    if (qBucket && item.level_bucket === qBucket) score += 8;
    if (qLevel && norm(item.level).includes(qLevel)) score += 6;
    if (qSubject && (norm(item.subject).includes(qSubject) || qSubject.includes(norm(item.subject)))) score += 10;
    if (qTopic && norm(item.title).includes(qTopic)) score += 12;

    const titleNorm = norm(item.title);
    const subjNorm = norm(item.subject);
    for (const tok of qTokens) {
      if (titleNorm.includes(tok)) score += 5;
      else if (subjNorm.includes(tok)) score += 4;
      else if (item.searchBlob.includes(tok)) score += 2;
    }

    if (score >= 4) {
      scored.push({ score, item });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, Math.max(1, Number(limit) || 3)).map(({ score, item }) => ({
    score,
    batch_id: item.batch_id,
    subject: item.subject,
    level: item.level,
    curriculum: item.curriculum,
    title: item.title,
    subtopic: item.subtopic,
    notes_excerpt: typeof item.notes === 'string' ? item.notes.slice(0, 800) : JSON.stringify(item.notes).slice(0, 800),
    examples: item.examples,
    exercises: item.exercises,
    homework: item.homework,
    project_work: item.project_work,
    group_work: item.group_work,
    visual_aid_references: item.visual_aid_references,
    expanded_teacher_script: item.expanded_teacher_script
  }));

  return {
    found: top.length > 0,
    total_batches: kb.total_batches,
    total_topics: kb.total_topics,
    matches: top
  };
}

/**
 * Summarize curriculum batch coverage by level bucket and subject.
 */
export function getBatchCoverageSummary(kb) {
  if (!kb || !kb.loaded) {
    return { loaded: false, total_batches: 0, total_topics: 0, by_level: {}, batches: [] };
  }
  const byLevel = {};
  for (const b of kb.batches) {
    const key = b.level_bucket || 'other';
    if (!byLevel[key]) byLevel[key] = { batches: 0, topics: 0, subjects: [] };
    byLevel[key].batches += 1;
    byLevel[key].topics += b.topics_count;
    byLevel[key].subjects.push(b.subject);
  }
  return {
    loaded: true,
    total_batches: kb.total_batches,
    total_topics: kb.total_topics,
    by_level: byLevel,
    batches: kb.batches
  };
}

/**
 * Format retrieved batch matches into a grounded prompt section for Gemini.
 */
export function buildBatchRagPrompt(searchResult, requestType = '') {
  if (!searchResult || !searchResult.found || !searchResult.matches.length) {
    return '';
  }
  const lines = [
    '=== RETRIEVED GHANA CURRICULUM KNOWLEDGE BASE ===',
    'Use the verified notes below as your primary reference when relevant. Do NOT invent curriculum indicator codes or claim details came from the supplied notes if they are not listed here.'
  ];
  if (requestType) {
    lines.push(`Requested output type: ${requestType}`);
  }
  for (const m of searchResult.matches) {
    lines.push(`\n[${m.batch_id}] ${m.subject} | ${m.level} | Topic: ${m.title}`);
    if (m.subtopic) lines.push(`Subtopic/Strand: ${m.subtopic}`);
    if (m.notes_excerpt) lines.push(`Notes: ${m.notes_excerpt}`);
    if (m.homework) lines.push(`Homework: ${typeof m.homework === 'string' ? m.homework : JSON.stringify(m.homework)}`);
    if (m.project_work) lines.push(`Project Work: ${typeof m.project_work === 'string' ? m.project_work : JSON.stringify(m.project_work)}`);
    if (m.group_work) lines.push(`Group Work: ${typeof m.group_work === 'string' ? m.group_work : JSON.stringify(m.group_work)}`);
    if (Array.isArray(m.visual_aid_references) && m.visual_aid_references.length > 0) {
      lines.push(`Visual Aids: ${m.visual_aid_references.map((v) => `${v.title} (${v.source_url})`).join('; ')}`);
    }
    if (m.expanded_teacher_script) {
      lines.push(`Teacher Script: ${JSON.stringify(m.expanded_teacher_script)}`);
    }
  }
  lines.push('=== END RETRIEVED CURRICULUM CONTEXT ===');
  return lines.join('\n');
}
