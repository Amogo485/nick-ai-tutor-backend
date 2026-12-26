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

const MODELS = [
  'gemini-3.8-flash',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite'
];

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'Nick AI Tutor Backend',
    geminiConfigured: Boolean(apiKey)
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
    { text: `${systemRole}\nSubject context: ${subject || 'Auto-detect'}\n\nStudent question:\n${question || 'Please solve the attached homework.'}` }
  ];

  if (req.file) {
    parts.push({
      inlineData: {
        mimeType: req.file.mimetype,
        data: req.file.buffer.toString('base64')
      }
    });
  }

  let lastErr;
  for (const modelName of MODELS) {
    try {
      const model = genAI.getGenerativeModel({ model: modelName });
      const result = await model.generateContent(parts);
      const answer = result.response.text();
      return res.json({ answer, mode, model: modelName });
    } catch (err) {
      lastErr = err;
      console.warn(`Model ${modelName} failed (${err?.status || 'err'}), trying next...`);
    }
  }

  console.error('All Gemini models failed:', lastErr);
  return res.status(503).json({
    error: 'Google Gemini is temporarily busy. Please try again in a few seconds.'
  });
});

app.listen(PORT, () => {
  console.log(`Nick AI Tutor backend running on port ${PORT}`);
});
