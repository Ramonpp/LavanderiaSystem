alter table public.acesso_conta add column encerrado_em timestamptz;

create function acesso_privado.desconectar_aparelho(p_sessao uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  usuario uuid := auth.uid();
  atual uuid := nullif(auth.jwt()->>'session_id', '')::uuid;
begin
  if usuario is null or not exists (
    select 1 from auth.sessions where id = atual and user_id = usuario
    and (not_after is null or not_after > now())
  ) then raise exception 'Sessão inválida'; end if;
  if not exists (
    select 1 from public.acesso_conta where sessao_id = p_sessao and usuario_id = usuario
  ) then raise exception 'Aparelho não encontrado'; end if;

  delete from auth.refresh_tokens where session_id = p_sessao and user_id = usuario::text;
  delete from auth.sessions where id = p_sessao and user_id = usuario;
  update public.acesso_conta set encerrado_em = coalesce(encerrado_em, now())
  where sessao_id = p_sessao and usuario_id = usuario;
end;
$$;
revoke all on function acesso_privado.desconectar_aparelho(uuid) from public, anon;
grant execute on function acesso_privado.desconectar_aparelho(uuid) to authenticated;
create function public.desconectar_aparelho(p_sessao uuid)
returns void language sql security invoker set search_path = '' as $$
  select acesso_privado.desconectar_aparelho(p_sessao);
$$;
revoke all on function public.desconectar_aparelho(uuid) from public, anon;
grant execute on function public.desconectar_aparelho(uuid) to authenticated;

drop function public.listar_acessos();
create function acesso_privado.listar_acessos()
returns table (
  sessao_id uuid, iniciado_em timestamptz, ultimo_acesso_em timestamptz,
  agente text, ip text, latitude double precision, longitude double precision,
  precisao_m double precision, localizacao_em timestamptz, atual boolean,
  ativa boolean, encerrado_em timestamptz
) language sql stable security definer set search_path = '' as $$
  select a.sessao_id, a.iniciado_em, a.ultimo_acesso_em, a.agente, host(a.ip),
    a.latitude, a.longitude, a.precisao_m, a.localizacao_em,
    a.sessao_id::text = auth.jwt()->>'session_id',
    exists(select 1 from auth.sessions s where s.id = a.sessao_id and s.user_id = auth.uid()
      and (s.not_after is null or s.not_after > now())),
    a.encerrado_em
  from public.acesso_conta a where a.usuario_id = auth.uid()
  and exists(select 1 from auth.sessions s where s.id::text = auth.jwt()->>'session_id'
    and s.user_id = auth.uid() and (s.not_after is null or s.not_after > now()))
  order by a.iniciado_em desc limit 50;
$$;
revoke all on function acesso_privado.listar_acessos() from public, anon;
grant execute on function acesso_privado.listar_acessos() to authenticated;
create function public.listar_acessos()
returns table (
  sessao_id uuid, iniciado_em timestamptz, ultimo_acesso_em timestamptz,
  agente text, ip text, latitude double precision, longitude double precision,
  precisao_m double precision, localizacao_em timestamptz, atual boolean,
  ativa boolean, encerrado_em timestamptz
) language sql stable security invoker set search_path = '' as $$
  select * from acesso_privado.listar_acessos();
$$;
revoke all on function public.listar_acessos() from public, anon;
grant execute on function public.listar_acessos() to authenticated;
