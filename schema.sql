-- MASTER 500-QUESTION BANK SYSTEM (PostgreSQL / Supabase)
-- Safe, non-destructive migration (IF NOT EXISTS everywhere)

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS question_banks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  country TEXT NOT NULL,
  curriculum TEXT NOT NULL,
  education_level TEXT NOT NULL,
  programme TEXT NOT NULL,
  exam_type TEXT NOT NULL,
  subject TEXT NOT NULL,
  target_count INT NOT NULL DEFAULT 500,
  validated_count INT NOT NULL DEFAULT 0,
  duplicates_rejected INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'incomplete' CHECK (status IN ('incomplete','generating','complete','paused')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (country, curriculum, education_level, programme, exam_type, subject)
);

CREATE TABLE IF NOT EXISTS questions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bank_id UUID NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
  topic TEXT NOT NULL,
  subtopic TEXT,
  difficulty TEXT NOT NULL CHECK (difficulty IN ('beginner','intermediate','advanced','challenging')),
  bloom_level TEXT NOT NULL CHECK (bloom_level IN ('remembering','understanding','applying','analysing','evaluating','creating')),
  format TEXT NOT NULL DEFAULT 'mcq' CHECK (format IN ('mcq','true_false','fill_blank','matching','short_answer','structured','essay','practical','case_study','diagram','data_interpretation','comprehension')),
  question_text TEXT NOT NULL,
  question_hash TEXT NOT NULL,
  options JSONB,
  correct_index INT CHECK (correct_index >= 0 AND correct_index <= 3),
  answer_key TEXT,
  explanation TEXT NOT NULL,
  marking_scheme TEXT,
  marks INT NOT NULL DEFAULT 1,
  source_type TEXT NOT NULL DEFAULT 'ai_generated' CHECK (source_type IN ('ai_generated','verified_public','official_past')),
  validated BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (bank_id, question_hash)
);

CREATE TABLE IF NOT EXISTS generation_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bank_id UUID NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
  batch_size INT NOT NULL DEFAULT 25,
  completed_batches INT NOT NULL DEFAULT 0,
  total_batches INT NOT NULL DEFAULT 20,
  accepted_count INT NOT NULL DEFAULT 0,
  rejected_count INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','paused','completed','failed')),
  last_error TEXT,
  started_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS student_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id TEXT NOT NULL,
  bank_id UUID NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
  question_id UUID NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  selected_index INT,
  is_correct BOOLEAN,
  cycle_number INT NOT NULL DEFAULT 1,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (student_id, question_id, cycle_number)
);

CREATE TABLE IF NOT EXISTS exam_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id TEXT NOT NULL,
  bank_id UUID NOT NULL REFERENCES question_banks(id) ON DELETE CASCADE,
  question_ids JSONB NOT NULL,
  answers JSONB NOT NULL DEFAULT '{}'::jsonb,
  flagged_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  score INT,
  total_questions INT NOT NULL DEFAULT 50,
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','submitted','expired')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  submitted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_q_bank_topic ON questions(bank_id, topic);
CREATE INDEX IF NOT EXISTS idx_q_bank_diff ON questions(bank_id, difficulty);
CREATE INDEX IF NOT EXISTS idx_q_bank_bloom ON questions(bank_id, bloom_level);
CREATE INDEX IF NOT EXISTS idx_attempts_student_bank ON student_attempts(student_id, bank_id, cycle_number);
CREATE INDEX IF NOT EXISTS idx_jobs_bank_status ON generation_jobs(bank_id, status);
