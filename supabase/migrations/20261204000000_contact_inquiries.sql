-- Run in Supabase before enabling the public contact form. No existing tables are changed.
create table if not exists public.contact_inquiries (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null,
  email text not null,
  company text,
  subject text not null,
  message text not null
);

create index if not exists contact_inquiries_email_created_idx
  on public.contact_inquiries (email, created_at desc);

alter table public.contact_inquiries enable row level security;
revoke all on public.contact_inquiries from public, anon, authenticated;

-- Public callers can submit only through this validated function. They cannot read inquiries.
create or replace function public.submit_contact_inquiry(
  p_name text,
  p_email text,
  p_company text,
  p_subject text,
  p_message text,
  p_website text default ''
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean_name text := btrim(p_name);
  clean_email text := lower(btrim(p_email));
  clean_company text := nullif(btrim(p_company), '');
  clean_message text := btrim(p_message);
begin
  -- Honeypot submissions receive a normal response but are not stored.
  if coalesce(p_website, '') <> '' then return; end if;

  if length(clean_name) not between 2 and 120
    or length(clean_email) not between 5 and 254
    or clean_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    or length(coalesce(clean_company, '')) > 160
    or p_subject not in ('project', 'consulting', 'partnership', 'other')
    or length(clean_message) not between 20 and 5000
  then
    raise exception 'Invalid inquiry' using errcode = '22023';
  end if;

  -- Limit repeated submissions from an email address. Keep the response generic.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(clean_email, 0));
  if (select count(*) from public.contact_inquiries
      where email = clean_email and created_at > now() - interval '1 hour') >= 3 then
    raise exception 'Too many inquiries' using errcode = 'P0001';
  end if;

  insert into public.contact_inquiries (name, email, company, subject, message)
  values (clean_name, clean_email, clean_company, p_subject, clean_message);
end;
$$;

revoke all on function public.submit_contact_inquiry(text, text, text, text, text, text) from public;
grant execute on function public.submit_contact_inquiry(text, text, text, text, text, text) to anon, authenticated;
