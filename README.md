# Nick AI Tutor Backend (Node.js / Express + Gemini API)

Secure backend proxy for **Smart Teacher and Student Assistance**. Keeps `GEMINI_API_KEY` on the server—never in frontend HTML/JS.

## Local Setup
1. Install dependencies: `npm install`
2. Copy `.env.example` to `.env` and add your real `GEMINI_API_KEY` from Google AI Studio.
3. Run: `npm start`
4. Verify health: `GET http://localhost:3000/api/health`

## Deploy on Render (Free Tier)
1. Push this folder to a GitHub repository.
2. On Render, click **New → Web Service** and connect the repository.
3. Render detects `render.yaml` automatically. Add your `GEMINI_API_KEY` under **Environment Variables**.
4. After deploy, update `solveHomeworkQuestion()` in `smart_teacher_student_assistant.html` to call `POST https://<your-render-url>/api/solve`.

## Endpoints
- `GET /api/health` — confirms server is running and whether `GEMINI_API_KEY` is configured.
- `POST /api/solve` — accepts JSON (`{ question, mode, level, subject, country }`) or `multipart/form-data` with a `file` upload (image/PDF up to 10 MB).
