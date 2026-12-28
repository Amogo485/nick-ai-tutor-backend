-- SMART TEACHER AND STUDENT ASSISTANCE
-- Central Educational Knowledge and Content Engine — Non-Destructive Schema Extension
-- Safe to run on top of existing schema.sql in Supabase PostgreSQL (uses CREATE TABLE IF NOT EXISTS).
-- Preserves all existing question_banks, questions, generation_jobs, student_attempts, and exam_sessions data.

CREATE TABLE IF NOT EXISTS educational_sources (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    source_type TEXT NOT NULL CHECK (source_type IN (
        'curriculum_authority', 'exam_board', 'open_educational_resource',
        'approved_textbook_publisher', 'university_resource', 'trusted_web'
    )),
    country TEXT NOT NULL DEFAULT 'Ghana',
    authority_url TEXT,
    license_status TEXT NOT NULL DEFAULT 'unknown',
    verification_status TEXT NOT NULL DEFAULT 'pending_review' CHECK (verification_status IN (
        'official_verified', 'verified_resource', 'supplementary', 'pending_review', 'rejected'
    )),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS curriculum_documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_id UUID REFERENCES educational_sources(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    country TEXT NOT NULL DEFAULT 'Ghana',
    curriculum TEXT NOT NULL,
    education_level TEXT NOT NULL,
    class_or_qualification TEXT,
    subject TEXT,
    edition_year TEXT,
    file_mime_type TEXT,
    storage_path TEXT,
    source_url TEXT,
    license_status TEXT NOT NULL DEFAULT 'permission_required',
    extracted_text TEXT,
    verification_status TEXT NOT NULL DEFAULT 'pending_review' CHECK (verification_status IN (
        'official_verified', 'verified_resource', 'suggested_catalogue', 'pending_review', 'rejected'
    )),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS educational_resources (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID REFERENCES curriculum_documents(id) ON DELETE SET NULL,
    source_id UUID REFERENCES educational_sources(id) ON DELETE SET NULL,
    resource_type TEXT NOT NULL CHECK (resource_type IN (
        'curriculum_document', 'syllabus', 'textbook_excerpt', 'teacher_note',
        'student_note', 'lesson_plan', 'presentation', 'diagram', 'illustration',
        'practical_guide', 'question_bank', 'marking_scheme', 'revision_material',
        'video_link', 'web_link'
    )),
    country TEXT NOT NULL DEFAULT 'Ghana',
    curriculum TEXT NOT NULL,
    education_level TEXT NOT NULL,
    class_or_qualification TEXT NOT NULL,
    subject TEXT NOT NULL,
    topic TEXT NOT NULL,
    subtopic TEXT,
    term_or_semester TEXT,
    title TEXT NOT NULL,
    author_or_publisher TEXT,
    publication_year TEXT,
    license_status TEXT NOT NULL DEFAULT 'permission_required',
    content_label TEXT NOT NULL DEFAULT 'supplementary_learning_material' CHECK (content_label IN (
        'official_curriculum_material', 'verified_educational_resource',
        'ai_generated_lesson', 'teacher_reviewed_lesson', 'supplementary_learning_material'
    )),
    content_text TEXT,
    external_url TEXT,
    verification_status TEXT NOT NULL DEFAULT 'pending_review',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS learning_topics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    country TEXT NOT NULL DEFAULT 'Ghana',
    curriculum TEXT NOT NULL,
    education_level TEXT NOT NULL,
    class_or_qualification TEXT NOT NULL,
    programme TEXT,
    subject TEXT NOT NULL,
    strand TEXT,
    sub_strand TEXT,
    topic TEXT NOT NULL,
    subtopic TEXT,
    learning_indicator TEXT,
    term_or_semester TEXT,
    verification_status TEXT NOT NULL DEFAULT 'suggested_catalogue',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS lesson_notes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    topic_id UUID REFERENCES learning_topics(id) ON DELETE CASCADE,
    audience TEXT NOT NULL CHECK (audience IN ('teacher', 'student')),
    subject TEXT NOT NULL,
    class_or_qualification TEXT NOT NULL,
    topic TEXT NOT NULL,
    subtopic TEXT,
    duration TEXT,
    sections JSONB NOT NULL DEFAULT '{}'::jsonb,
    content_label TEXT NOT NULL DEFAULT 'ai_generated_lesson' CHECK (content_label IN (
        'official_curriculum_material', 'verified_educational_resource',
        'ai_generated_lesson', 'teacher_reviewed_lesson', 'supplementary_learning_material'
    )),
    verification_status TEXT NOT NULL DEFAULT 'pending_review',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS generated_lessons (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    topic_id UUID REFERENCES learning_topics(id) ON DELETE SET NULL,
    country TEXT NOT NULL DEFAULT 'Ghana',
    curriculum TEXT NOT NULL,
    education_level TEXT NOT NULL,
    class_or_qualification TEXT NOT NULL,
    subject TEXT NOT NULL,
    topic TEXT NOT NULL,
    model_used TEXT,
    teacher_version JSONB,
    student_version JSONB,
    retrieved_resource_ids UUID[] DEFAULT '{}',
    content_label TEXT NOT NULL DEFAULT 'ai_generated_lesson',
    approval_status TEXT NOT NULL DEFAULT 'pending_review' CHECK (approval_status IN (
        'pending_review', 'approved', 'rejected', 'needs_revision'
    )),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS lesson_references (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    lesson_id UUID REFERENCES generated_lessons(id) ON DELETE CASCADE,
    resource_id UUID REFERENCES educational_resources(id) ON DELETE SET NULL,
    reference_title TEXT NOT NULL,
    reference_url TEXT,
    citation_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS content_reviews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    lesson_id UUID REFERENCES generated_lessons(id) ON DELETE CASCADE,
    resource_id UUID REFERENCES educational_resources(id) ON DELETE CASCADE,
    reviewer_role TEXT NOT NULL DEFAULT 'admin',
    alignment_ok BOOLEAN,
    accuracy_ok BOOLEAN,
    calculations_ok BOOLEAN,
    grammar_ok BOOLEAN,
    duplicate_detected BOOLEAN DEFAULT FALSE,
    review_notes TEXT,
    decision TEXT NOT NULL DEFAULT 'pending_review' CHECK (decision IN (
        'approved', 'rejected', 'needs_revision', 'pending_review'
    )),
    reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS content_generation_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    country TEXT NOT NULL DEFAULT 'Ghana',
    curriculum TEXT NOT NULL,
    education_level TEXT NOT NULL,
    class_or_qualification TEXT NOT NULL,
    subject TEXT NOT NULL,
    topic_range TEXT,
    batch_size INTEGER NOT NULL DEFAULT 5 CHECK (batch_size BETWEEN 1 AND 50),
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN (
        'queued', 'running', 'completed', 'failed', 'cancelled'
    )),
    completed_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    error_log TEXT,
    estimated_api_calls INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS content_coverage (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    country TEXT NOT NULL DEFAULT 'Ghana',
    curriculum TEXT NOT NULL,
    education_level TEXT NOT NULL,
    class_or_qualification TEXT NOT NULL,
    subject TEXT NOT NULL,
    total_topics INTEGER NOT NULL DEFAULT 0,
    topics_with_verified_resources INTEGER NOT NULL DEFAULT 0,
    topics_with_complete_notes INTEGER NOT NULL DEFAULT 0,
    topics_incomplete INTEGER NOT NULL DEFAULT 0,
    topics_awaiting_review INTEGER NOT NULL DEFAULT 0,
    topics_missing_resources INTEGER NOT NULL DEFAULT 0,
    question_bank_count INTEGER NOT NULL DEFAULT 0,
    last_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
