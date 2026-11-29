create table public.acesso_conta (
  sessao_id uuid primary key,
  usuario_id uuid not null references auth.users(id) on delete cascade,
  iniciado_em timestamptz not null,
  ultimo_acesso_em timestamptz not null,
  agente text,
  ip inet,
  latitude double precision check (latitude between -90 and 90),
  longitude double precision check (longitude between -180 and 180),
  precisao_m double precision check (precisao_m >= 0),
  localizacao_em timestamptz,
  check ((latitude is null) = (longitude is null))
);
create index acesso_conta_usuario_data_idx on public.acesso_conta(usuario_id, iniciado_em desc);
alter table public.acesso_conta enable row level security;
revoke all on public.acesso_conta from anon, authenticated;
grant select on public.acesso_conta to authenticated;
create policy acesso_proprio on public.acesso_conta for select to authenticated
using (usuario_id = (select auth.uid()));

create function public.registrar_acesso(
  p_latitude double precision default null,
  p_longitude double precision default null,
  p_precisao double precision default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  usuario uuid := auth.uid();
  sessao uuid := nullif(auth.jwt()->>'session_id', '')::uuid;
begin
  if usuario is null or sessao is null or not exists (
    select 1 from auth.sessions where id = sessao and user_id = usuario
      and (not_after is null or not_after > now())
  ) then raise exception 'Sessão inválida'; end if;
  if (p_latitude is null) <> (p_longitude is null) then
    raise exception 'Localização incompleta';
  end if;
  -- Recupera as sessões existentes sem copiar tokens ou credenciais.
  insert into public.acesso_conta (sessao_id, usuario_id, iniciado_em, ultimo_acesso_em, agente, ip)
  select id, user_id, created_at, coalesce(updated_at, created_at), user_agent, ip
  from auth.sessions where user_id = usuario
  on conflict (sessao_id) do nothing;

  update public.acesso_conta a set
    ultimo_acesso_em = now(),
    agente = s.user_agent,
    ip = s.ip,
    latitude = coalesce(p_latitude, a.latitude),
    longitude = coalesce(p_longitude, a.longitude),
    precisao_m = case when p_latitude is not null then p_precisao else a.precisao_m end,
    localizacao_em = case when p_latitude is not null then now() else a.localizacao_em end
  from auth.sessions s
  where a.sessao_id = sessao and a.usuario_id = usuario and s.id = sessao and s.user_id = usuario;
end;
$$;
revoke all on function public.registrar_acesso(double precision, double precision, double precision) from public, anon;
grant execute on function public.registrar_acesso(double precision, double precision, double precision) to authenticated;

create function public.listar_acessos()
returns table (
  sessao_id uuid, iniciado_em timestamptz, ultimo_acesso_em timestamptz,
  agente text, ip text, latitude double precision, longitude double precision,
  precisao_m double precision, localizacao_em timestamptz, atual boolean
) language sql stable security invoker set search_path = '' as $$
  select a.sessao_id, a.iniciado_em, a.ultimo_acesso_em, a.agente, host(a.ip),
    a.latitude, a.longitude, a.precisao_m, a.localizacao_em,
    a.sessao_id::text = auth.jwt()->>'session_id'
  from public.acesso_conta a where a.usuario_id = auth.uid()
  order by a.iniciado_em desc limit 50;
$$;
revoke all on function public.listar_acessos() from public, anon;
grant execute on function public.listar_acessos() to authenticated;
