-- StudySGK AI - Account-Only Cloud Sync Supabase PostgreSQL Schema & Strict RLS
-- Chạy script này trong Supabase SQL Editor.
-- Mọi bảng đều gắn cứng user_id = auth.uid(), thu hồi toàn bộ quyền anon, và khóa Storage ở chế độ PRIVATE.

create extension if not exists "pgcrypto";

-- 1. Profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  full_name text,
  grade_level text default '12',
  preferred_series text default 'Kết nối tri thức',
  timezone text default 'Asia/Ho_Chi_Minh',
  streak_count int not null default 0,
  last_study_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Textbooks (metadata + Private Supabase Storage path; per-user sha256 uniqueness)
create table if not exists public.textbooks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null,
  original_filename text,
  subject text not null,
  book_series text,
  grade text,
  storage_path text,
  public_url text,
  file_size_bytes bigint,
  file_hash text,
  file_sha256 text,
  index_status text default 'ready',
  page_offset int not null default 0,
  total_chapters int not null default 0,
  total_lessons int not null default 0,
  error_message text,
  page_count int,
  toc_json jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.textbooks add column if not exists original_filename text;
alter table public.textbooks add column if not exists page_offset int not null default 0;
alter table public.textbooks add column if not exists total_chapters int not null default 0;
alter table public.textbooks add column if not exists total_lessons int not null default 0;
alter table public.textbooks add column if not exists error_message text;
alter table public.textbooks add column if not exists page_count int;
alter table public.textbooks add column if not exists toc_json jsonb;
alter table public.textbooks add column if not exists updated_at timestamptz not null default now();

-- Drop any accidental global unique on file_sha256 / file_hash and enforce per-(user_id, file_sha256) uniqueness
alter table public.textbooks drop constraint if exists textbooks_file_sha256_key;
alter table public.textbooks drop constraint if exists textbooks_file_hash_key;
create unique index if not exists idx_textbooks_user_sha256_unique
  on public.textbooks(user_id, file_sha256)
  where file_sha256 is not null;

-- 3. Study Snippets
create table if not exists public.study_snippets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  textbook_id uuid references public.textbooks(id) on delete set null,
  subject text,
  chapter text,
  lesson text,
  page_number int,
  source_type text check (source_type in ('toc', 'pdf_text', 'pdf_crop', 'paste_text', 'paste_image')),
  content_text text,
  image_base64 text,
  created_at timestamptz not null default now()
);

-- 4. Clean Lessons (TextbookCleanerEngine)
create table if not exists public.clean_lessons (
  id uuid primary key default gen_random_uuid(),
  textbook_id uuid not null references public.textbooks(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  chapter_index int not null,
  chapter_title text not null,
  lesson_index int not null,
  lesson_title text not null,
  printed_page_start int not null default 1,
  printed_page_end int not null default 1,
  pdf_page_start int not null default 1,
  pdf_page_end int not null default 1,
  status text not null default 'pending' check (status in ('pending', 'processing', 'done', 'error')),
  theory_blocks jsonb not null default '[]'::jsonb,
  formula_cards jsonb not null default '[]'::jsonb,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (textbook_id, chapter_index, lesson_index)
);

-- 5. Textbook Exercise Pool
create table if not exists public.textbook_exercise_pool (
  id uuid primary key default gen_random_uuid(),
  clean_lesson_id uuid not null references public.clean_lessons(id) on delete cascade,
  textbook_id uuid not null references public.textbooks(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  exercise_index int not null default 1,
  exercise_type text not null default 'bai_tap' check (
    exercise_type in ('luyen_tap', 'van_dung', 'bai_tap', 'bai_tap_cuoi_chuong', 'trac_nghiem', 'other')
  ),
  title text,
  content text not null default '',
  exercises jsonb not null default '[]'::jsonb,
  source_page int,
  created_at timestamptz not null default now()
);

alter table public.clean_lessons add column if not exists error_message text;
alter table public.clean_lessons add column if not exists updated_at timestamptz not null default now();
alter table public.textbook_exercise_pool add column if not exists exercises jsonb not null default '[]'::jsonb;

-- 6. Quizzes (JSONB)
create table if not exists public.quizzes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null,
  subject text,
  chapter text,
  config jsonb not null,
  questions jsonb not null,
  source_snippet_ids uuid[] default '{}',
  created_at timestamptz not null default now()
);

-- 7. Quiz Attempts (both in-progress cross-device sync & submitted results)
create table if not exists public.quiz_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  quiz_id uuid references public.quizzes(id) on delete set null,
  subject text,
  chapter text,
  status text not null default 'submitted' check (status in ('in_progress', 'submitted')),
  draft_answers jsonb not null default '{}'::jsonb,
  flagged_questions int[] not null default '{}',
  deadline_at timestamptz,
  remaining_seconds int,
  answers jsonb not null default '{}'::jsonb,
  score numeric(5,2) not null default 0,
  max_score numeric(5,2) not null default 10,
  correct_count int not null default 0,
  total_questions int not null default 0,
  duration_seconds int not null default 0,
  completed_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 8. Study Guides
create table if not exists public.study_guides (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  textbook_id uuid references public.textbooks(id) on delete set null,
  title text not null,
  subject text,
  items jsonb not null default '[]'::jsonb,
  mastered_ids text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 9. Mistake Bank (SM-2 spaced repetition)
create table if not exists public.mistake_bank (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  question_hash text not null,
  source_type text not null default 'exam' check (source_type in ('exam', 'feynman')),
  subject text not null,
  chapter text,
  lesson text,
  question_data jsonb not null,
  user_answer jsonb,
  correct_answer jsonb,
  explanation text,
  sgk_quote text,
  mistake_reason text not null default 'forgot_knowledge' check (
    mistake_reason in ('forgot_knowledge', 'wrong_formula', 'careless_reading', 'other')
  ),
  wrong_count int not null default 1,
  ease_factor numeric(4,2) not null default 2.50,
  interval_days int not null default 1,
  repetitions int not null default 0,
  next_review_at date not null default current_date,
  last_reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, question_hash)
);

-- 10. Voice Sessions
create table if not exists public.voice_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  subject text,
  mode text not null default 'socratic' check (mode in ('socratic', 'direct')),
  transport text not null default 'live_audio' check (transport in ('live_audio', 'standard_voice', 'text')),
  messages jsonb not null default '[]'::jsonb,
  whiteboard_history jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 11. User Learning Progress
create table if not exists public.user_learning_progress (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  subject text not null,
  study_dates date[] not null default '{}',
  total_minutes int not null default 0,
  mastery_score numeric(5,2) not null default 0,
  updated_at timestamptz not null default now(),
  unique (user_id, subject)
);

-- 12. User Workspace State (restores active book/lesson/page/tab across devices)
create table if not exists public.user_workspace_state (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  active_textbook_id uuid references public.textbooks(id) on delete set null,
  active_lesson_id text,
  active_pdf_page int not null default 1,
  active_tab text not null default 'tutor',
  collapsed_chapter_ids jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.user_workspace_state add column if not exists collapsed_chapter_ids jsonb not null default '[]'::jsonb;

alter table public.user_workspace_state add column if not exists collapsed_chapter_ids jsonb not null default '[]'::jsonb;

-- 13. Central Learning Checkpoints (Checkpoint & Resume Engine with Optimistic Locking)
create table if not exists public.learning_checkpoints (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  item_type text not null check (
    item_type in (
      'textbook_pdf',
      'clean_notebook',
      'quiz_attempt',
      'study_guide',
      'voice_session',
      'flashcard_deck',
      'feynman_session'
    )
  ),
  item_id uuid not null,
  textbook_id uuid references public.textbooks(id) on delete cascade,
  title text not null,
  subtitle text not null default '',
  progress_percent int not null default 0 check (progress_percent >= 0 and progress_percent <= 100),
  status text not null default 'in_progress' check (status in ('in_progress', 'completed')),
  checkpoint_data jsonb not null default '{}'::jsonb,
  version int not null default 1,
  updated_at timestamptz not null default now(),
  unique (user_id, item_type, item_id)
);

alter table public.learning_checkpoints add column if not exists textbook_id uuid references public.textbooks(id) on delete cascade;

-- Indexes on user_id and query paths for fast RLS-scoped scans
create index if not exists idx_profiles_user_id on public.profiles(user_id);
create index if not exists idx_textbooks_user on public.textbooks(user_id, created_at desc);
create index if not exists idx_textbooks_user_hash on public.textbooks(user_id, file_hash);
create index if not exists idx_snippets_user on public.study_snippets(user_id, created_at desc);
create index if not exists idx_clean_lessons_order on public.clean_lessons(textbook_id, chapter_index asc, lesson_index asc);
create index if not exists idx_clean_lessons_user on public.clean_lessons(user_id, textbook_id);
create index if not exists idx_exercise_pool_user on public.textbook_exercise_pool(user_id, clean_lesson_id, exercise_index asc);
create index if not exists idx_quizzes_user on public.quizzes(user_id, created_at desc);
create index if not exists idx_attempts_user_completed on public.quiz_attempts(user_id, status, completed_at desc);
create index if not exists idx_study_guides_user on public.study_guides(user_id, updated_at desc);
create index if not exists idx_mistakes_user_due on public.mistake_bank(user_id, next_review_at);
create index if not exists idx_voice_user_updated on public.voice_sessions(user_id, updated_at desc);
create index if not exists idx_learning_progress_user on public.user_learning_progress(user_id);
create index if not exists idx_learning_checkpoints_user_status on public.learning_checkpoints(user_id, status, updated_at desc);

-- Revoke ALL access from anonymous role (`anon`), grant exclusively to `authenticated`
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- Enable Row Level Security (RLS) on every table
alter table public.profiles enable row level security;
alter table public.textbooks enable row level security;
alter table public.study_snippets enable row level security;
alter table public.clean_lessons enable row level security;
alter table public.textbook_exercise_pool enable row level security;
alter table public.quizzes enable row level security;
alter table public.quiz_attempts enable row level security;
alter table public.study_guides enable row level security;
alter table public.mistake_bank enable row level security;
alter table public.voice_sessions enable row level security;
alter table public.user_learning_progress enable row level security;
alter table public.user_workspace_state enable row level security;
alter table public.learning_checkpoints enable row level security;

-- Helper block to define clean strict (select auth.uid()) = user_id policies on all tables
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'profiles',
    'textbooks',
    'study_snippets',
    'clean_lessons',
    'textbook_exercise_pool',
    'quizzes',
    'quiz_attempts',
    'study_guides',
    'mistake_bank',
    'voice_sessions',
    'user_learning_progress',
    'user_workspace_state',
    'learning_checkpoints'
  ] loop
    execute format('drop policy if exists "%s_select_own" on public.%I', tbl, tbl);
    execute format('drop policy if exists "%s_insert_own" on public.%I', tbl, tbl);
    execute format('drop policy if exists "%s_update_own" on public.%I', tbl, tbl);
    execute format('drop policy if exists "%s_delete_own" on public.%I', tbl, tbl);

    execute format(
      'create policy "%s_select_own" on public.%I for select to authenticated using ((select auth.uid()) = user_id)',
      tbl, tbl
    );
    execute format(
      'create policy "%s_insert_own" on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)',
      tbl, tbl
    );
    execute format(
      'create policy "%s_update_own" on public.%I for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)',
      tbl, tbl
    );
    execute format(
      'create policy "%s_delete_own" on public.%I for delete to authenticated using ((select auth.uid()) = user_id)',
      tbl, tbl
    );
  end loop;
end $$;

-- Auto-create profile when a new auth user signs up
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, user_id, full_name)
  values (new.id, new.id, coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- Private Supabase Storage buckets: 'textbooks' (50MB PDF only) and 'handwriting_uploads'
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('textbooks', 'textbooks', false, 52428800, array['application/pdf']),
  ('handwriting_uploads', 'handwriting_uploads', false, 52428800, null)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = coalesce(excluded.allowed_mime_types, storage.buckets.allowed_mime_types);

drop policy if exists "textbooks_storage_select_own" on storage.objects;
drop policy if exists "textbooks_storage_insert_own" on storage.objects;
drop policy if exists "textbooks_storage_update_own" on storage.objects;
drop policy if exists "textbooks_storage_delete_own" on storage.objects;

create policy "textbooks_storage_select_own" on storage.objects
  for select to authenticated using (
    bucket_id in ('textbooks', 'handwriting_uploads')
    and (select auth.uid())::text = (storage.foldername(name))[1]
  );
create policy "textbooks_storage_insert_own" on storage.objects
  for insert to authenticated with check (
    bucket_id in ('textbooks', 'handwriting_uploads')
    and (select auth.uid())::text = (storage.foldername(name))[1]
  );
create policy "textbooks_storage_update_own" on storage.objects
  for update to authenticated using (
    bucket_id in ('textbooks', 'handwriting_uploads')
    and (select auth.uid())::text = (storage.foldername(name))[1]
  ) with check (
    bucket_id in ('textbooks', 'handwriting_uploads')
    and (select auth.uid())::text = (storage.foldername(name))[1]
  );
create policy "textbooks_storage_delete_own" on storage.objects
  for delete to authenticated using (
    bucket_id in ('textbooks', 'handwriting_uploads')
    and (select auth.uid())::text = (storage.foldername(name))[1]
  );
