-- Run once in the Supabase SQL Editor, before deploying the new backend.
begin;

create table public.affiliate_product_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  slug text not null unique check (char_length(slug) <= 100 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  is_active boolean not null default true,
  sort_order integer not null default 0 check (sort_order >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.affiliate_products (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 150),
  description text not null default '' check (char_length(description) <= 2000),
  image_url text not null check (char_length(image_url) between 1 and 2048),
  affiliate_url text not null check (char_length(affiliate_url) <= 2048 and affiliate_url ~* '^https://[^/]+'),
  platform text not null check (char_length(btrim(platform)) between 1 and 80),
  category_id uuid not null references public.affiliate_product_categories(id) on delete restrict,
  is_active boolean not null default false,
  is_featured boolean not null default false,
  sort_order integer not null default 0 check (sort_order >= 0),
  click_count bigint not null default 0 check (click_count >= 0),
  -- Audit identifier stored as text to support existing numeric or UUID user IDs
  -- without changing the users table or coupling to account-deletion behavior.
  created_by text not null check (char_length(created_by) between 1 and 128),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index affiliate_products_category_idx on public.affiliate_products(category_id);
create index affiliate_products_catalog_idx on public.affiliate_products
  (is_active, is_featured desc, sort_order, created_at desc, id);
create index affiliate_categories_catalog_idx on public.affiliate_product_categories
  (is_active, sort_order, name, id);

-- API uses the existing server-side Supabase service-role client only.
alter table public.affiliate_products enable row level security;
alter table public.affiliate_product_categories enable row level security;
revoke all on public.affiliate_products, public.affiliate_product_categories from public, anon, authenticated;
grant select, insert, update, delete on public.affiliate_products, public.affiliate_product_categories to service_role;

-- Ignore click-only updates so an admin edit is not conflicted by a click.
create function public.affiliate_touch_updated_at()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end;
$$;
revoke all on function public.affiliate_touch_updated_at() from public, anon, authenticated;
grant execute on function public.affiliate_touch_updated_at() to service_role;

create trigger affiliate_product_touch before update of
  name, description, image_url, affiliate_url, platform, category_id, is_active, is_featured, sort_order
on public.affiliate_products for each row execute function public.affiliate_touch_updated_at();

create trigger affiliate_category_touch before update of name, slug, is_active, sort_order
on public.affiliate_product_categories for each row execute function public.affiliate_touch_updated_at();

-- One atomic SQL update: concurrent clicks cannot overwrite one another.
-- Inactive products and products in inactive categories cannot be opened.
create function public.affiliate_record_click(p_product_id uuid)
returns table(affiliate_url text)
language sql security invoker set search_path = '' as $$
  update public.affiliate_products as p
  set click_count = p.click_count + 1
  from public.affiliate_product_categories as c
  where p.id = p_product_id and p.category_id = c.id
    and p.is_active and c.is_active
  returning p.affiliate_url;
$$;
revoke all on function public.affiliate_record_click(uuid) from public, anon, authenticated;
grant execute on function public.affiliate_record_click(uuid) to service_role;

create function public.affiliate_product_analytics()
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'total_products', count(*),
    'active_products', count(*) filter (where p.is_active and c.is_active),
    'featured_products', count(*) filter (where p.is_active and c.is_active and p.is_featured),
    'total_clicks', coalesce(sum(p.click_count), 0)
  )
  from public.affiliate_products p
  join public.affiliate_product_categories c on c.id = p.category_id;
$$;
revoke all on function public.affiliate_product_analytics() from public, anon, authenticated;
grant execute on function public.affiliate_product_analytics() to service_role;

insert into public.affiliate_product_categories (name, slug, sort_order) values
  ('Drawing & Sketching', 'drawing-sketching', 10),
  ('Colours & Painting', 'colours-painting', 20),
  ('Brushes & Tools', 'brushes-tools', 30),
  ('Sketchbooks & Paper', 'sketchbooks-paper', 40)
on conflict (slug) do nothing;
commit;
