create schema if not exists acesso_privado;
revoke all on schema acesso_privado from public, anon;
grant usage on schema acesso_privado to authenticated;
alter function public.registrar_acesso(double precision, double precision, double precision) set schema acesso_privado;
create function public.registrar_acesso(
  p_latitude double precision default null,
  p_longitude double precision default null,
  p_precisao double precision default null
) returns void language sql security invoker set search_path = '' as $$
  select acesso_privado.registrar_acesso(p_latitude, p_longitude, p_precisao);
$$;
revoke all on function public.registrar_acesso(double precision, double precision, double precision) from public, anon;
grant execute on function public.registrar_acesso(double precision, double precision, double precision) to authenticated;
