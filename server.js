import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { GoogleGenerativeAI } from '@google/generative-ai';

const app = express();
const PORT = process.env.PORT || 3000;
const apiKey = process.env.GEMINI_API_KEY;

app.use(cors({ origin: process.env.ALLOWED_ORIGIN || '*' }));
app.use(express.json({ limit: '10mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }
});

const PRIMARY_MODEL = (process.env.GEMINI_PRIMARY_MODEL || 'gemini-2.5-flash').trim();
const BACKUP_MODELS = (process.env.GEMINI_BACKUP_MODELS || 'gemini-3.8-flash,gemini-2.5-flash-lite')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);
const MODEL_LIST = [...new Set([PRIMARY_MODEL, ...BACKUP_MODELS])];

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS || 45000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getStatus(err) {
  return Number(err?.status || err?.response?.status || err?.error?.code || 0);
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
    backupModels: BACKUP_MODELS
  });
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
  const country = (req.body.country || '').trim();

  if (!question && !req.file) {
    return res.status(400).json({
      error: 'Please provide a question or upload an image/PDF.'
    });
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const systemRole =
    mode === 'learn'
      ? `You are Nick AI Tutor, a patient, expert personal teacher. Teach clearly at the student's level (${level || 'general'})${country ? ` in ${country}` : ''}. Match the response style to the actual question (definitions with examples, comparisons with tables, math with formulas/substitutions/verification, essays with structure). Never force a math template onto non-math questions.`
      : `You are Nick AI Tutor in Quick Answer Mode. Give the direct, accurate answer first, followed by concise working or explanation.`;

  const parts = [
    {
      text: `${systemRole}\nSubject context: ${subject || 'Auto-detect'}\n\nStudent question:\n${question || 'Please solve the attached homework.'}`
    }
  ];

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
        const answer = result.response.text();
        return res.json({
          answer,
          mode,
          model: modelName,
          attempts: attempt
        });
      } catch (err) {
        const status = getStatus(err);
        const msg = err?.message || 'Unknown Gemini API error';
        attemptsLog.push({ model: modelName, attempt, status, msg });
        console.warn(`[${modelName}] attempt ${attempt}/${MAX_ATTEMPTS} failed (status=${status}): ${msg}`);

        // Do NOT retry permanent auth/bad-request errors
        if (status === 400 || status === 401 || status === 403) {
          return res.status(status === 400 ? 400 : 502).json({
            error:
              status === 400
                ? 'The request could not be processed. Please rephrase your question and try again.'
                : 'Gemini API authentication failed on the server. Please check GEMINI_API_KEY on Render.'
          });
        }

        // Model retired / not found -> skip retries and move immediately to backup model
        if (status === 404) {
          break;
        }

        // Retryable temporary errors -> exponential backoff with jitter
        if (RETRYABLE_STATUS.has(status) && attempt < MAX_ATTEMPTS) {
          const base = Math.min(4000, 600 * 2 ** (attempt - 1));
          const jitter = Math.floor(Math.random() * 400);
          await sleep(base + jitter);
          continue;
        }

        break;
      }
    }
  }

  console.error('All Gemini models failed:', attemptsLog);
  return res.status(503).json({
    error: 'All configured Gemini models are temporarily unavailable. Please click Retry in a few seconds.'
  });
});

app.listen(PORT, () => {
  console.log(`Nick AI Tutor backend running on port ${PORT} | Primary: ${PRIMARY_MODEL} | Backups: ${BACKUP_MODELS.join(', ')}`);
});
