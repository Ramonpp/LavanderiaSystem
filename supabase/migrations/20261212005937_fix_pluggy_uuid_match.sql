do $$
declare
  v_definition text;
begin
  select pg_get_functiondef('public.pluggy_conciliar_transacao(jsonb,text)'::regprocedure)
  into v_definition;

  v_definition := replace(v_definition, 'min(c.id)', 'min(c.id::text)::uuid');
  execute v_definition;
end $$;
