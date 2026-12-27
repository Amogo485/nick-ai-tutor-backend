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
