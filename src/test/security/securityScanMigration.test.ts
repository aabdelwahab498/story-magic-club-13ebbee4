// Applies supabase/migrations/20261211000000_security_scan_hardening.sql to a
// real (in-process) Postgres via PGlite on top of a minimal Supabase-shaped
// schema, then checks each guard as an anon / authenticated / service caller.
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const MIGRATION = readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261211000000_security_scan_hardening.sql"),
  "utf8",
);

const ADMIN = "00000000-0000-4000-8000-0000000000aa";
const EDITOR = "00000000-0000-4000-8000-0000000000ed";
const OWNER = "00000000-0000-4000-8000-000000000001";

const BASE_SCHEMA = `
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE ROLE service_role NOLOGIN;

  CREATE SCHEMA auth;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
    $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
  CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
    $$ SELECT nullif(current_setting('test.role', true), '') $$;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

  CREATE TYPE public.app_role AS ENUM ('admin','user','editor','super_admin','support');
  CREATE TABLE public.user_roles (user_id uuid NOT NULL, role public.app_role NOT NULL);
  CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
  RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
    $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;
  INSERT INTO public.user_roles VALUES ('${ADMIN}', 'admin'), ('${EDITOR}', 'editor');

  CREATE TABLE public.contact_messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL, email text NOT NULL, subject text, message text NOT NULL
  );
  ALTER TABLE public.contact_messages ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "Anyone submits contact message" ON public.contact_messages
    FOR INSERT TO anon, authenticated WITH CHECK (true);
  GRANT INSERT ON public.contact_messages TO anon, authenticated;

  CREATE TABLE public.ai_story_history (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL, title text, audio_url text
  );

  CREATE TABLE public.blog_posts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    slug text NOT NULL UNIQUE,
    title jsonb NOT NULL DEFAULT '{}', excerpt jsonb NOT NULL DEFAULT '{}',
    content jsonb NOT NULL DEFAULT '{}', cover_image text, category_id uuid,
    tags text[] DEFAULT '{}', seo_title jsonb NOT NULL DEFAULT '{}',
    seo_description jsonb NOT NULL DEFAULT '{}',
    published boolean NOT NULL DEFAULT false, published_at timestamptz,
    submission_status text NOT NULL DEFAULT 'approved',
    reviewed_by uuid, reviewed_at timestamptz,
    views integer NOT NULL DEFAULT 0, created_by uuid
  );

  CREATE TABLE public.user_api_keys (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL, provider text NOT NULL, label text, base_url text
  );
  GRANT SELECT, INSERT ON public.user_api_keys TO authenticated;
  GRANT UPDATE (label, base_url) ON public.user_api_keys TO authenticated;
`;

let db: PGlite;

async function as(role: string | null, uid: string | null) {
  await db.exec(`SELECT set_config('test.role', '${role ?? ""}', false);`);
  await db.exec(`SELECT set_config('test.uid', '${uid ?? ""}', false);`);
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(BASE_SCHEMA);
  await db.exec(MIGRATION);
}, 60_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await db.exec("RESET ROLE;");
  await as(null, null);
});

describe("contact_messages (critical #2)", () => {
  it("rejects direct inserts from anon and authenticated Data API callers", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role};`);
      await expect(
        db.query("INSERT INTO public.contact_messages (name,email,message) VALUES ('a','a@b.co','hi')"),
      ).rejects.toThrow(/permission denied/i);
      await db.exec("RESET ROLE;");
    }
  });

  it("still lets the service-role Edge Function store messages", async () => {
    await as("service_role", null);
    const r = await db.query<{ id: string }>(
      "INSERT INTO public.contact_messages (name,email,message) VALUES ('a','a@b.co','hi') RETURNING id",
    );
    expect(r.rows).toHaveLength(1);
  });
});

describe("ai_story_history.audio_url (critical #4)", () => {
  it("blocks owners from setting audio_url on insert or update", async () => {
    await as("authenticated", OWNER);
    await expect(
      db.query(
        `INSERT INTO public.ai_story_history (user_id, audio_url) VALUES ('${OWNER}', 'http://169.254.169.254/latest/meta-data/')`,
      ),
    ).rejects.toThrow(/server controlled/);

    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO public.ai_story_history (user_id, title) VALUES ('${OWNER}', 't') RETURNING id`,
    );
    const id = rows[0].id;
    await expect(
      db.query(`UPDATE public.ai_story_history SET audio_url = 'http://127.0.0.1:6379/' WHERE id = '${id}'`),
    ).rejects.toThrow(/server controlled/);

    // Editing other columns and clearing the URL stay allowed.
    await db.query(`UPDATE public.ai_story_history SET title = 'new' WHERE id = '${id}'`);
    await db.query(`UPDATE public.ai_story_history SET audio_url = NULL WHERE id = '${id}'`);
  });

  it("lets server-side jobs write audio_url", async () => {
    await as("service_role", null);
    const { rows } = await db.query<{ audio_url: string }>(
      `INSERT INTO public.ai_story_history (user_id, audio_url)
       VALUES ('${OWNER}', 'https://abc.supabase.co/storage/v1/object/public/story-audio/x.mp3')
       RETURNING audio_url`,
    );
    expect(rows[0].audio_url).toContain("story-audio");
  });
});

describe("blog_posts review (warning: editors publish without review)", () => {
  it("forces editor inserts to pending and unpublished", async () => {
    await as("authenticated", EDITOR);
    const { rows } = await db.query<{ published: boolean; submission_status: string; published_at: string | null }>(
      `INSERT INTO public.blog_posts (slug, published, published_at, submission_status, created_by)
       VALUES ('editor-post', true, now(), 'approved', '${EDITOR}')
       RETURNING published, submission_status, published_at`,
    );
    expect(rows[0]).toEqual({ published: false, submission_status: "pending", published_at: null });
  });

  it("refuses editor attempts to publish or approve", async () => {
    await as("authenticated", EDITOR);
    await db.query(`INSERT INTO public.blog_posts (slug, created_by) VALUES ('p2', '${EDITOR}')`);
    await expect(
      db.query("UPDATE public.blog_posts SET published = true WHERE slug = 'p2'"),
    ).rejects.toThrow(/Only administrators/);
    await expect(
      db.query("UPDATE public.blog_posts SET submission_status = 'approved' WHERE slug = 'p2'"),
    ).rejects.toThrow(/Only administrators/);
  });

  it("lets admins approve and publish, and sends edited posts back to review", async () => {
    await as("authenticated", EDITOR);
    await db.query(`INSERT INTO public.blog_posts (slug, created_by) VALUES ('p3', '${EDITOR}')`);

    await as("authenticated", ADMIN);
    await db.query(
      `UPDATE public.blog_posts SET published = true, published_at = now(), submission_status = 'approved',
       reviewed_by = '${ADMIN}', reviewed_at = now() WHERE slug = 'p3'`,
    );

    // A counter-only change by a non-admin keeps the post live.
    await as("authenticated", EDITOR);
    await db.query("UPDATE public.blog_posts SET views = views + 1 WHERE slug = 'p3'");
    let r = await db.query<{ published: boolean; submission_status: string }>(
      "SELECT published, submission_status FROM public.blog_posts WHERE slug = 'p3'",
    );
    expect(r.rows[0]).toEqual({ published: true, submission_status: "approved" });

    // A content edit by the editor unpublishes it until an admin re-approves.
    await db.query(`UPDATE public.blog_posts SET content = '{"en":"edited"}' WHERE slug = 'p3'`);
    r = await db.query("SELECT published, submission_status FROM public.blog_posts WHERE slug = 'p3'");
    expect(r.rows[0]).toEqual({ published: false, submission_status: "pending" });
  });
});

describe("user_api_keys.base_url (warning #8: BYOK arbitrary sites)", () => {
  it("rejects client-set custom provider URLs", async () => {
    await as("authenticated", OWNER);
    await expect(
      db.query(
        `INSERT INTO public.user_api_keys (user_id, provider, base_url) VALUES ('${OWNER}', 'custom', 'http://169.254.169.254/')`,
      ),
    ).rejects.toThrow(/Custom provider URLs/);

    await db.query(`INSERT INTO public.user_api_keys (user_id, provider) VALUES ('${OWNER}', 'openai')`);
    await expect(
      db.query(`UPDATE public.user_api_keys SET base_url = 'https://evil.example.com' WHERE user_id = '${OWNER}'`),
    ).rejects.toThrow(/Custom provider URLs/);
  });

  it("revokes the column-level UPDATE grant on base_url", async () => {
    await db.exec("SET ROLE authenticated;");
    await expect(
      db.query("UPDATE public.user_api_keys SET base_url = NULL"),
    ).rejects.toThrow(/permission denied/i);
    await db.query("UPDATE public.user_api_keys SET label = 'ok'");
  });
});
