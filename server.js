import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { GoogleGenerativeAI } from '@google/generative-ai';
import {
  loadKnowledgeBatches,
  searchKnowledgeBatches,
  getBatchCoverageSummary,
  buildBatchRagPrompt
} from './knowledgeEngineService.js';

const app = express();
const PORT = process.env.PORT || 3000;
const apiKey = process.env.GEMINI_API_KEY;

app.use(cors({ origin: process.env.ALLOWED_ORIGIN || '*' }));
app.use(express.json({ limit: '10mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }
});

// Load the 78 curriculum knowledge batches safely at startup
let knowledgeBase = { loaded: false, total_batches: 0, total_topics: 0, batches: [], topicIndex: [] };
try {
  knowledgeBase = loadKnowledgeBatches();
  console.log(`[KnowledgeEngine] Loaded ${knowledgeBase.total_batches} batches (${knowledgeBase.total_topics} topics) from ${knowledgeBase.source_dir}`);
} catch (err) {
  console.warn('[KnowledgeEngine] Failed to load local knowledge batches:', err?.message || err);
}

const PRIMARY_MODEL = (process.env.GEMINI_PRIMARY_MODEL || 'gemini-2.5-flash').trim();
const BACKUP_MODELS = (process.env.GEMINI_BACKUP_MODELS || 'gemini-2.5-flash-lite,gemini-3.8-flash')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);
const MODEL_LIST = [...new Set([PRIMARY_MODEL, ...BACKUP_MODELS])];

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 2;
const REQUEST_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS || 20000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getStatus(err) {
  return Number(err?.status || err?.response?.status || err?.error?.code || 0);
}


function formatLocalKnowledgeFallback(retrieval, question, requestType) {
  if (!retrieval || !retrieval.found || !retrieval.matches.length) {
    return null;
  }
  const lines = [
    `Here is the relevant content directly from your saved Ghana Curriculum Knowledge Base (${retrieval.matches.length} matched topic${retrieval.matches.length === 1 ? '' : 's'}):`
  ];
  for (const m of retrieval.matches) {
    lines.push(`\n### ${m.subject} (${m.level}) — ${m.title}`);
    if (m.subtopic) lines.push(`**Strand / Subtopic:** ${m.subtopic}`);
    if (m.notes_excerpt) lines.push(`\n${m.notes_excerpt}`);
    if (m.homework) lines.push(`\n**Homework:** ${typeof m.homework === 'string' ? m.homework : JSON.stringify(m.homework)}`);
    if (m.project_work) lines.push(`\n**Project Work:** ${typeof m.project_work === 'string' ? m.project_work : JSON.stringify(m.project_work)}`);
    if (m.group_work) lines.push(`\n**Group Work:** ${typeof m.group_work === 'string' ? m.group_work : JSON.stringify(m.group_work)}`);
    if (Array.isArray(m.visual_aid_references) && m.visual_aid_references.length > 0) {
      lines.push(`\n**Visual Aids:**\n` + m.visual_aid_references.map((v) => `- ${v.title}: ${v.usage_tip || v.source_url}`).join('\n'));
    }
    if (m.expanded_teacher_script) {
      lines.push(`\n**Teacher Script:** Warm-up: ${m.expanded_teacher_script.warm_up_hook || ''} | Practice: ${m.expanded_teacher_script.hands_on_practice || ''}`);
    }
  }
  lines.push(`\n_(Served directly from your saved curriculum backend while Gemini models were temporarily unavailable.)_`);
  return lines.join('\n');
}

function detectRequestType(text) {
  const t = String(text || '').toLowerCase();
  if (t.includes('lesson plan')) return 'lesson_plan';
  if (t.includes('lesson note') || t.includes('notes')) return 'lesson_notes';
  if (t.includes('homework') || t.includes('assignment')) return 'homework';
  if (t.includes('project')) return 'project_work';
  if (t.includes('group work') || t.includes('group activity')) return 'group_work';
  if (t.includes('exam') || t.includes('quiz') || t.includes('test') || t.includes('exercise')) return 'examination';
  return 'tutoring_explanation';
}

async function generateWithTimeout(model, parts, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      model.generateContent(parts),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const e = new Error(`Model request timed out after ${timeoutMs}ms`);
          e.status = 504;
          reject(e);
        }, timeoutMs);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'Nick AI Tutor Backend',
    geminiConfigured: Boolean(apiKey),
    primaryModel: PRIMARY_MODEL,
    backupModels: BACKUP_MODELS,
    knowledgeBaseLoaded: Boolean(knowledgeBase.loaded),
    knowledgeBatchesLoaded: knowledgeBase.total_batches || 0,
    knowledgeTopicsIndexed: knowledgeBase.total_topics || 0
  });
});

app.get('/api/knowledge/coverage', (_req, res) => {
  res.json(getBatchCoverageSummary(knowledgeBase));
});

app.get('/api/knowledge/search', (req, res) => {
  try {
    const result = searchKnowledgeBatches(
      knowledgeBase,
      {
        q: req.query.q || '',
        subject: req.query.subject || '',
        level: req.query.level || '',
        topic: req.query.topic || '',
        subtopic: req.query.subtopic || ''
      },
      req.query.limit || 5
    );
    res.json(result);
  } catch (err) {
    res.status(500).json({ found: false, error: 'Knowledge search failed.', details: err?.message });
  }
});

app.post('/api/solve', upload.single('file'), async (req, res) => {
  if (!apiKey) {
    return res.status(503).json({
      error: 'GEMINI_API_KEY is not configured on the server.'
    });
  }

  const question = (req.body.question || '').trim();
  const mode = req.body.mode === 'quick' ? 'quick' : 'learn';
  const level = (req.body.level || '').trim();
  const subject = (req.body.subject || '').trim();
  const topic = (req.body.topic || '').trim();
  const subtopic = (req.body.subtopic || '').trim();
  const country = (req.body.country || 'Ghana').trim();

  if (!question && !req.file) {
    return res.status(400).json({
      error: 'Please provide a question or upload an image/PDF.'
    });
  }

  // Retrieve grounded context from the 78 curriculum batches (never crashes on failure)
  let retrieval = { found: false, matches: [], total_batches: knowledgeBase.total_batches || 0 };
  let ragContext = '';
  const requestType = detectRequestType(question);
  try {
    retrieval = searchKnowledgeBatches(knowledgeBase, { question, subject, level, topic, subtopic }, 3);
    ragContext = buildBatchRagPrompt(retrieval, requestType);
  } catch (err) {
    console.warn('[KnowledgeEngine] Retrieval error during /api/solve:', err?.message || err);
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const systemRole =
    mode === 'learn'
      ? `You are Nick AI Tutor, a patient, expert personal teacher. Teach clearly at the student's level (${level || 'general'})${country ? ` in ${country}` : ''}. Match the response style to the actual question (definitions with examples, comparisons with tables, math with formulas/substitutions/verification, essays with structure). Never force a math template onto non-math questions. If curriculum notes are provided below, ground your answer in them; if none are provided, do not claim your answer came from the supplied notes.`
      : `You are Nick AI Tutor in Quick Answer Mode. Give the direct, accurate answer first, followed by concise working or explanation.`;

  const promptSections = [
    systemRole,
    `Subject context: ${subject || 'Auto-detect'} | Level: ${level || 'Auto-detect'}`,
    ragContext ? ragContext : 'Note: No matching local curriculum batch was found for this specific query.',
    `Student question:\n${question || 'Please solve the attached homework.'}`
  ];

  const parts = [{ text: promptSections.join('\n\n') }];

  if (req.file) {
    parts.push({
      inlineData: {
        mimeType: req.file.mimetype,
        data: req.file.buffer.toString('base64')
      }
    });
  }

  const attemptsLog = [];

  for (const modelName of MODEL_LIST) {
    const model = genAI.getGenerativeModel({ model: modelName });

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const result = await generateWithTimeout(model, parts, REQUEST_TIMEOUT_MS);
        const text = result?.response?.text?.() || '';
        return res.json({
          answer: text,
          model: modelName,
          mode,
          knowledge_retrieval: {
            used: Boolean(retrieval.found),
            request_type: requestType,
            total_batches_indexed: retrieval.total_batches || 0,
            matched_batches: retrieval.matches.map((m) => m.batch_id),
            matched_topics: retrieval.matches.map((m) => ({
              batch_id: m.batch_id,
              subject: m.subject,
              level: m.level,
              title: m.title
            }))
          }
        });
      } catch (err) {
        const status = getStatus(err);
        attemptsLog.push({ model: modelName, attempt, status, message: err?.message });
        if (RETRYABLE_STATUS.has(status) && attempt < MAX_ATTEMPTS) {
          await sleep(400 * attempt);
          continue;
        }
        break;
      }
    }
  }

  const localAnswer = formatLocalKnowledgeFallback(retrieval, question, requestType);
  if (localAnswer) {
    return res.json({
      answer: localAnswer,
      model: 'local_knowledge_base_fallback',
      mode,
      knowledge_retrieval: {
        used: true,
        fallback_used: true,
        request_type: requestType,
        total_batches_indexed: retrieval.total_batches || 0,
        matched_batches: retrieval.matches.map((m) => m.batch_id),
        matched_topics: retrieval.matches.map((m) => ({
          batch_id: m.batch_id,
          subject: m.subject,
          level: m.level,
          title: m.title
        }))
      },
      gemini_attempts: attemptsLog
    });
  }

  return res.status(502).json({
    error: 'All configured Gemini models failed to respond, and no local curriculum note matched this query.',
    attempts: attemptsLog
  });
});


app.post('/api/teacher/lesson-plan', async (req, res) => {
  if (!apiKey) {
    return res.status(503).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
  }

  const level = (req.body.level || '').trim();
  const subject = (req.body.subject || '').trim();
  const topic = (req.body.topic || '').trim();
  const subtopic = (req.body.subtopic || '').trim();
  const durationMinutes = Number(req.body.duration_minutes || 40);
  const classSize = req.body.class_size ? Number(req.body.class_size) : null;
  const country = (req.body.country || 'Ghana').trim();

  if (!subject && !topic) {
    return res.status(400).json({ error: 'Please provide at least a subject or topic.' });
  }

  let retrieval = { found: false, matches: [], total_batches: knowledgeBase.total_batches || 0 };
  let ragContext = '';
  try {
    retrieval = searchKnowledgeBatches(knowledgeBase, { subject, level, topic, subtopic, question: `${subject} ${topic} ${subtopic}` }, 3);
    ragContext = buildBatchRagPrompt(retrieval, 'lesson_plan');
  } catch (err) {
    console.warn('[KnowledgeEngine] Retrieval error during /api/teacher/lesson-plan:', err?.message || err);
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const prompt = [
    `You are an expert Ghana NaCCA/GES curriculum specialist helping a teacher prepare a ready-to-teach lesson plan and lesson notes (${country}).`,
    `Level: ${level || 'Not specified'} | Subject: ${subject || 'Not specified'} | Topic: ${topic || 'Not specified'}${subtopic ? ` | Subtopic: ${subtopic}` : ''} | Duration: ${durationMinutes} minutes${classSize ? ` | Class size: ${classSize}` : ''}.`,
    ragContext ? ragContext : 'Note: No matching local curriculum batch was found for this specific request. Do not claim details came from the supplied notes.',
    `Structure the lesson note clearly with:
1. Lesson Header (Subject, Level, Topic, Duration)
2. Learning Objectives & Core Competencies
3. Teaching & Learning Resources (TLRs) / Visual Aids
4. Phase 1 — Starter / Warm-Up Hook
5. Phase 2 — Main Lesson / Guided Discovery & Content Notes
6. Phase 3 — Practice (Class Exercise, Group Work, Homework, Project Work)
7. Assessment Check & Closure / Reflection`
  ].join('\n\n');

  const attemptsLog = [];
  for (const modelName of MODEL_LIST) {
    const model = genAI.getGenerativeModel({ model: modelName });
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const result = await generateWithTimeout(model, [{ text: prompt }], REQUEST_TIMEOUT_MS);
        const text = result?.response?.text?.() || '';
        return res.json({
          lesson_plan: text,
          model: modelName,
          knowledge_retrieval: {
            used: Boolean(retrieval.found),
            total_batches_indexed: retrieval.total_batches || 0,
            matched_batches: retrieval.matches.map((m) => m.batch_id),
            matched_topics: retrieval.matches.map((m) => ({
              batch_id: m.batch_id,
              subject: m.subject,
              level: m.level,
              title: m.title,
              visual_aids_count: Array.isArray(m.visual_aid_references) ? m.visual_aid_references.length : 0
            }))
          }
        });
      } catch (err) {
        const status = getStatus(err);
        attemptsLog.push({ model: modelName, attempt, status, message: err?.message });
        if (RETRYABLE_STATUS.has(status) && attempt < MAX_ATTEMPTS) {
          await sleep(400 * attempt);
          continue;
        }
        break;
      }
    }
  }

  return res.status(502).json({
    error: 'All configured Gemini models failed to respond.',
    attempts: attemptsLog
  });
});


app.post('/api/teacher/scheme-of-work', async (req, res) => {
  if (!apiKey) {
    return res.status(503).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
  }
  const level = (req.body.level || '').trim();
  const subject = (req.body.subject || '').trim();
  const term = (req.body.term || 'Term 1').trim();
  const weeks = Math.min(Math.max(Number(req.body.weeks || 12), 1), 16);
  const country = (req.body.country || 'Ghana').trim();

  if (!subject) {
    return res.status(400).json({ error: 'Please select a subject to generate a scheme of work.' });
  }

  let retrieval = { found: false, matches: [], total_batches: knowledgeBase.total_batches || 0 };
  let ragContext = '';
  try {
    retrieval = searchKnowledgeBatches(knowledgeBase, { level, subject, question: `${level} ${subject}` }, 6);
    ragContext = buildBatchRagPrompt(retrieval, 'scheme_of_work');
  } catch (err) {
    console.warn('[KnowledgeEngine] Retrieval error during /api/teacher/scheme-of-work:', err?.message || err);
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const prompt = [
    `You are an expert Ghana NaCCA/GES curriculum planner (${country}).`,
    `Generate a structured ${weeks}-week Scheme of Work for ${level || 'selected class'} — ${subject} (${term}).`,
    ragContext ? ragContext : 'Note: No matching local curriculum batch was found. Do not claim details came from the supplied notes.',
    `Present as a clear week-by-week table with: Week | Strand / Topic | Subtopic / Key Learning Objectives | Teaching & Learning Activities + Visual Aids | Assessment (Class Exercise, Homework, Group/Project Work).`
  ].join('\n\n');

  for (const modelName of MODEL_LIST) {
    const model = genAI.getGenerativeModel({ model: modelName });
    try {
      const result = await generateWithTimeout(model, [{ text: prompt }], REQUEST_TIMEOUT_MS);
      return res.json({
        scheme_of_work: result?.response?.text?.() || '',
        model: modelName,
        knowledge_retrieval: {
          used: Boolean(retrieval.found),
          matched_batches: retrieval.matches.map((m) => m.batch_id),
          matched_topics: retrieval.matches.map((m) => ({ batch_id: m.batch_id, subject: m.subject, level: m.level, title: m.title }))
        }
      });
    } catch {
      continue;
    }
  }
  return res.status(502).json({ error: 'All configured Gemini models failed to respond.' });
});

app.post('/api/assistant/task', async (req, res) => {
  if (!apiKey) {
    return res.status(503).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
  }
  const role = (req.body.role || 'student').toLowerCase() === 'teacher' ? 'teacher' : 'student';
  const taskType = (req.body.task_type || 'teach').trim(); // teach | homework | lesson_plan | lesson_notes | scheme_of_work | project_work | group_work | exam
  const level = (req.body.level || '').trim();
  const subject = (req.body.subject || '').trim();
  const topic = (req.body.topic || '').trim();
  const input = (req.body.question || req.body.prompt || '').trim();

  let retrieval = { found: false, matches: [], total_batches: knowledgeBase.total_batches || 0 };
  let ragContext = '';
  try {
    retrieval = searchKnowledgeBatches(knowledgeBase, { level, subject, topic, question: `${subject} ${topic} ${input}` }, 4);
    ragContext = buildBatchRagPrompt(retrieval, taskType);
  } catch (err) {
    console.warn('[KnowledgeEngine] Retrieval error during /api/assistant/task:', err?.message || err);
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const prompt = [
    `You are Nick AI Tutor inside SMART TEACHER AND STUDENT ASSISTANCE.`,
    `Active user role: ${role} | Task: ${taskType} | Class/Level: ${level || 'Not specified'} | Subject: ${subject || 'Not specified'} | Topic: ${topic || 'Not specified'}.`,
    ragContext ? ragContext : 'Note: No matching local curriculum batch was found. Do not claim details came from the supplied notes.',
    role === 'teacher'
      ? `Produce a ready-to-use teacher deliverable for "${taskType}" grounded in the retrieved curriculum notes, visual aids, and activities.`
      : `Teach or solve the student's "${taskType}" clearly at the ${level || 'student'} level, showing step-by-step reasoning and practical examples.`,
    input ? `User request:\n${input}` : ''
  ].filter(Boolean).join('\n\n');

  for (const modelName of MODEL_LIST) {
    const model = genAI.getGenerativeModel({ model: modelName });
    try {
      const result = await generateWithTimeout(model, [{ text: prompt }], REQUEST_TIMEOUT_MS);
      return res.json({
        role,
        task_type: taskType,
        output: result?.response?.text?.() || '',
        model: modelName,
        knowledge_retrieval: {
          used: Boolean(retrieval.found),
          matched_batches: retrieval.matches.map((m) => m.batch_id),
          matched_topics: retrieval.matches.map((m) => ({ batch_id: m.batch_id, subject: m.subject, level: m.level, title: m.title }))
        }
      });
    } catch {
      continue;
    }
  }
  return res.status(502).json({ error: 'All configured Gemini models failed to respond.' });
});

app.listen(PORT, () => {
  console.log(`Nick AI Tutor backend running on port ${PORT}`);
});
