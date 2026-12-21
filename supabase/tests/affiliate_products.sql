-- Run after migration in Supabase SQL Editor. All test data is rolled back.
begin;
do $$
declare
  c uuid;
  p uuid;
  result_count integer;
  stored_count bigint;
  initial_timestamp timestamptz;
  current_timestamp_value timestamptz;
begin
  insert into public.affiliate_product_categories(name,slug)
    values ('SQL test category','sql-test-' || gen_random_uuid()::text) returning id into c;
  insert into public.affiliate_products(name, image_url, affiliate_url, platform, category_id, created_by)
    values ('SQL test product','https://images.example.org/a.png','https://merchant.example.org/product?tag=test','Test',c,'test-admin')
    returning id, updated_at into p, initial_timestamp;

  select count(*) into result_count from public.affiliate_record_click(p);
  if result_count <> 0 then raise exception 'Draft product accepted a click'; end if;

  update public.affiliate_products set is_active = true where id = p;
  select updated_at into initial_timestamp from public.affiliate_products where id = p;
  perform public.affiliate_record_click(p);
  perform public.affiliate_record_click(p);
  select click_count, updated_at into stored_count, current_timestamp_value
    from public.affiliate_products where id = p;
  if stored_count <> 2 then raise exception 'Click count incorrect'; end if;
  if current_timestamp_value <> initial_timestamp then raise exception 'Click changed edit timestamp'; end if;

  update public.affiliate_product_categories set is_active = false where id = c;
  select count(*) into result_count from public.affiliate_record_click(p);
  if result_count <> 0 then raise exception 'Inactive category accepted click'; end if;

  begin
    delete from public.affiliate_product_categories where id = c;
    raise exception 'Category FK did not prevent deletion';
  exception when foreign_key_violation then null;
  end;

  if has_table_privilege('anon','public.affiliate_products','SELECT') or
     has_table_privilege('authenticated','public.affiliate_products','UPDATE') or
     has_function_privilege('anon','public.affiliate_record_click(uuid)','EXECUTE') or
     has_function_privilege('authenticated','public.affiliate_product_analytics()','EXECUTE') then
    raise exception 'Unexpected direct client permission';
  end if;
  if not has_function_privilege('service_role','public.affiliate_record_click(uuid)','EXECUTE') then
    raise exception 'Service role missing click permission';
  end if;
  if (public.affiliate_product_analytics()->>'total_products')::bigint < 1 then
    raise exception 'Analytics missing products';
  end if;
  raise notice 'Affiliate SQL checks passed';
end $$;
rollback;
