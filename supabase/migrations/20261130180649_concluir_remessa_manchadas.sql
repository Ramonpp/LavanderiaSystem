create function private.finalizar_lavagem_com_manchas(p_pedido uuid, p_pendentes jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare
  pedido public.pedido;
  esperado jsonb;
  peca record;
  quantidade integer := 0;
begin
  if auth.uid() is null or not private.usuario_autorizado() then raise exception 'Acesso não autorizado'; end if;
  select * into pedido from public.pedido where id=p_pedido for update;
  if pedido.id is null or pedido.deletado_em is not null then raise exception 'Pedido não encontrado'; end if;
  if pedido.status='pronto' then return 0; end if;
  if pedido.status<>'em_lavagem' then raise exception 'Pedido não está em lavagem'; end if;
  perform 1 from public.item_pedido where pedido_id=p_pedido order by id for update;
  if p_pendentes is null or jsonb_typeof(p_pendentes)<>'array' then raise exception 'Lista de peças inválida'; end if;
  -- Compara com a conferência exibida para não separar peças alteradas em outro aparelho.
  select coalesce(jsonb_agg(jsonb_build_object('item_id',i.id,'indice',s.indice) order by i.id,s.indice),'[]'::jsonb)
  into esperado
  from public.item_pedido i cross join lateral generate_series(0,i.quantidade-1) s(indice)
  where i.pedido_id=p_pedido and not coalesce((i.pecas->s.indice->>'conferido')::boolean,false)
    and not exists(select 1 from public.peca_retida r where r.item_origem_id=i.id and r.indice_origem=s.indice and r.estado<>'cancelada');
  if esperado<>(select coalesce(jsonb_agg(e.value order by (e.value->>'item_id')::uuid,(e.value->>'indice')::integer),'[]'::jsonb) from jsonb_array_elements(p_pendentes) e(value))
  then raise exception 'A conferência mudou em outro aparelho. Atualize e confira as peças restantes.'; end if;
  for peca in
    select i.id,s.indice,
      coalesce(nullif(trim(i.pecas->s.indice->>'id_peca'),''),'Sem número · peça '||(s.indice+1)::text) as numero
    from public.item_pedido i cross join lateral generate_series(0,i.quantidade-1) s(indice)
    where i.pedido_id=p_pedido and not coalesce((i.pecas->s.indice->>'conferido')::boolean,false)
      and not exists(select 1 from public.peca_retida r where r.item_origem_id=i.id and r.indice_origem=s.indice and r.estado<>'cancelada')
    order by i.id,s.indice
  loop
    perform private.separar_manchada(peca.id,peca.indice,left(peca.numero,100),'Área de manchadas',null);
    quantidade := quantidade+1;
  end loop;
  perform private.finalizar_lavagem(p_pedido);
  return quantidade;
end;
$$;
create function public.finalizar_lavagem_com_manchas(p_pedido uuid,p_pendentes jsonb)
returns integer language sql security invoker set search_path='' as $$
  select private.finalizar_lavagem_com_manchas(p_pedido,p_pendentes);
$$;
revoke all on function public.finalizar_lavagem_com_manchas(uuid,jsonb),private.finalizar_lavagem_com_manchas(uuid,jsonb) from public,anon;
grant execute on function public.finalizar_lavagem_com_manchas(uuid,jsonb),private.finalizar_lavagem_com_manchas(uuid,jsonb) to authenticated;

create function private.descrever_peca_retida(p_id uuid,p_numero text,p_local text,p_observacoes text)
returns void language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or not private.usuario_autorizado() then raise exception 'Acesso não autorizado'; end if;
  if p_numero is null or length(trim(p_numero)) not between 1 and 100 then raise exception 'Informe a numeração da peça'; end if;
  update public.peca_retida set numero=trim(p_numero),
    local_guardado=coalesce(nullif(trim(p_local),''),'Área de manchadas'),
    observacoes=nullif(trim(p_observacoes),''),atualizado_em=now()
  where id=p_id and estado in ('manchada','pronta','em_remessa');
  if not found then raise exception 'A peça foi entregue ou não está mais no controle'; end if;
end;
$$;
create function public.descrever_peca_retida(p_id uuid,p_numero text,p_local text,p_observacoes text)
returns void language sql security invoker set search_path='' as $$
  select private.descrever_peca_retida(p_id,p_numero,p_local,p_observacoes);
$$;
revoke all on function public.descrever_peca_retida(uuid,text,text,text),private.descrever_peca_retida(uuid,text,text,text) from public,anon;
grant execute on function public.descrever_peca_retida(uuid,text,text,text),private.descrever_peca_retida(uuid,text,text,text) to authenticated;
notify pgrst, 'reload schema';
