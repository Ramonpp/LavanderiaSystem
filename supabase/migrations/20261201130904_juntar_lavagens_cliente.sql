begin;

alter table public.pedido
  add column lavagens_agrupadas jsonb not null default '[]'::jsonb,
  add column pedido_unificado_id uuid references public.pedido(id);
create index pedido_unificado_id_idx on public.pedido(pedido_unificado_id)
  where pedido_unificado_id is not null;

-- A prévia e a confirmação usam os mesmos cálculos e regras de acesso.
create function private.preparar_uniao_lavagens(p_ids uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_quantidade integer;
  v_pedido public.pedido;
  v_cliente uuid;
  v_status public.pedido_status;
  v_sugerido numeric := 0;
  v_separado numeric := 0;
  v_peso numeric := 0;
  v_valor numeric;
  v_pago numeric;
  v_assinatura text;
  v_registros jsonb := '[]';
begin
  if auth.uid() is null or not private.usuario_autorizado() then
    raise exception 'Usuário não autorizado';
  end if;
  v_quantidade := cardinality(p_ids);
  if v_quantidade is null or v_quantidade < 2 or v_quantidade > 20
    or v_quantidade <> (select count(distinct id) from unnest(p_ids) id) then
    raise exception 'Selecione de 2 a 20 lavagens diferentes.';
  end if;
  if (select count(*) from public.pedido where id = any(p_ids)) <> v_quantidade then
    raise exception 'Uma das lavagens não foi encontrada. Atualize a lista.';
  end if;
  for v_pedido in select * from public.pedido where id = any(p_ids) order by data_pedido,id loop
    if v_pedido.deletado_em is not null or v_pedido.status = 'cancelado'
      or v_pedido.pedido_unificado_id is not null then
      raise exception 'Uma das lavagens foi excluída ou já foi juntada. Atualize a lista.';
    end if;
    if v_pedido.pagamento_status = 'pago' then
      raise exception 'Selecione apenas lavagens com pagamento em aberto.';
    end if;
    if v_cliente is not null and v_pedido.cliente_id <> v_cliente then
      raise exception 'Só é possível juntar lavagens do mesmo cliente.';
    end if;
    if v_status is not null and v_pedido.status <> v_status then
      raise exception 'As lavagens precisam estar na mesma etapa de serviço.';
    end if;
    v_cliente := v_pedido.cliente_id;
    v_status := v_pedido.status;
    v_valor := coalesce(v_pedido.preco_fixo, v_pedido.peso_kg * coalesce(v_pedido.preco_por_kg,0))
      + v_pedido.adicional_pecas;
    v_valor := greatest(0, case when v_pedido.desconto_tipo = 'percentual'
      then v_valor * (1 - v_pedido.desconto_valor / 100)
      else v_valor - v_pedido.desconto_valor end);
    v_sugerido := v_sugerido + v_valor;
    v_separado := v_separado + greatest(40,v_valor);
    v_peso := v_peso + v_pedido.peso_kg;
    v_registros := v_registros || jsonb_build_array(to_jsonb(v_pedido));
  end loop;
  select coalesce(sum(valor) filter (where estornado_em is null),0),
    md5(coalesce(jsonb_agg(to_jsonb(pg) order by id)::text,''))
  into v_pago,v_assinatura from public.pagamento pg where pedido_id = any(p_ids);
  return jsonb_build_object('assinatura',md5(v_registros::text || v_assinatura),
    'valor_sugerido',round(v_sugerido,2),'valor_separado',round(v_separado,2),
    'total_pago',v_pago,'peso_kg',v_peso,'quantidade',v_quantidade);
end;
$$;

create function public.preparar_uniao_lavagens(p_ids uuid[])
returns jsonb language sql security invoker set search_path = '' as $$
  select private.preparar_uniao_lavagens(p_ids);
$$;

create function private.juntar_lavagens(p_ids uuid[],p_valor numeric,p_assinatura text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_previa jsonb;
  v_destino uuid;
  v_pedido public.pedido;
  v_historico jsonb := '[]';
  v_itens jsonb;
  v_adicional numeric;
  v_total numeric;
  v_prevista date;
  v_expedicao timestamptz;
  v_entregue timestamptz;
  v_observacoes text;
begin
  if auth.uid() is null or not private.usuario_autorizado() then
    raise exception 'Usuário não autorizado';
  end if;
  if p_valor is null or p_valor::text in ('NaN','Infinity','-Infinity')
    or p_valor < 0 or p_valor > 1000000 or p_valor <> round(p_valor,2) then
    raise exception 'Informe um valor válido, com até duas casas decimais.';
  end if;
  -- Mesma ordem em todas as uniões; o registro de pagamento também trava o pedido.
  perform id from public.pedido where id = any(p_ids) order by id for update;
  perform id from public.pagamento where pedido_id = any(p_ids) order by id for update;
  perform id from public.item_pedido where pedido_id = any(p_ids) order by id for update;
  v_previa := private.preparar_uniao_lavagens(p_ids);
  if p_assinatura is null or v_previa->>'assinatura' <> p_assinatura then
    raise exception 'As lavagens mudaram. Confira os valores novamente antes de juntar.';
  end if;
  v_total := greatest(40,p_valor);
  if (v_previa->>'total_pago')::numeric > v_total then
    raise exception 'O valor já pago ultrapassa o novo total. Ajuste os pagamentos antes de juntar.';
  end if;
  select id into v_destino from public.pedido where id = any(p_ids) order by data_pedido,id limit 1;
  for v_pedido in select * from public.pedido where id = any(p_ids) order by data_pedido,id loop
    if jsonb_array_length(v_pedido.lavagens_agrupadas) > 0 then
      v_historico := v_historico || v_pedido.lavagens_agrupadas;
    else
      select coalesce(jsonb_agg(to_jsonb(i) order by id),'[]') into v_itens
        from public.item_pedido i where pedido_id = v_pedido.id;
      v_historico := v_historico || jsonb_build_array(
        (to_jsonb(v_pedido) - 'lavagens_agrupadas') || jsonb_build_object('itens_originais',v_itens));
    end if;
  end loop;
  select sum(adicional_pecas),max(data_prevista_entrega),
    case when count(expedicao_em) = count(*) then max(expedicao_em) end,
    max(entregue_em),string_agg(nullif(observacoes,''),E'\n\n' order by data_pedido,id)
  into v_adicional,v_prevista,v_expedicao,v_entregue,v_observacoes
  from public.pedido where id = any(p_ids);

  -- Mantém IDs, conferência, manchas, fotos no histórico e datas de pagamento.
  update public.item_pedido set pedido_id = v_destino where pedido_id = any(p_ids) and pedido_id <> v_destino;
  update public.pagamento set pedido_id = v_destino where pedido_id = any(p_ids) and pedido_id <> v_destino;
  update public.cobranca_evento set pedido_id = v_destino where pedido_id = any(p_ids) and pedido_id <> v_destino;
  update public.peca_retida set pedido_remessa_id = v_destino
    where pedido_remessa_id = any(p_ids) and pedido_remessa_id <> v_destino;
  update public.pedido set
    peso_kg = (v_previa->>'peso_kg')::numeric,
    preco_por_kg = null,preco_fixo = greatest(0,p_valor - v_adicional),
    adicional_pecas = v_adicional,desconto_tipo = 'fixo',desconto_valor = greatest(0,v_adicional - p_valor),
    pagamento_status = case when (v_previa->>'total_pago')::numeric >= v_total then 'pago'::public.pedido_pagamento_status
      when (v_previa->>'total_pago')::numeric > 0 then 'em_andamento'::public.pedido_pagamento_status
      else 'devendo'::public.pedido_pagamento_status end,
    data_prevista_entrega = v_prevista,expedicao_em = v_expedicao,entregue_em = v_entregue,
    lavagens_agrupadas = v_historico,
    observacoes = 'Lavagens reunidas: ' || (select string_agg(to_char((x->>'data_pedido')::date,'DD/MM/YYYY'),', ')
      from jsonb_array_elements(v_historico) x) || E'.\n' || coalesce(v_observacoes,'')
  where id = v_destino;
  update public.pedido set pedido_unificado_id = v_destino,deletado_em = now(),status = 'cancelado'
    where id = any(p_ids) and id <> v_destino;
  return v_destino;
end;
$$;

create function public.juntar_lavagens(p_ids uuid[],p_valor numeric,p_assinatura text)
returns uuid language sql security invoker set search_path = '' as $$
  select private.juntar_lavagens(p_ids,p_valor,p_assinatura);
$$;

revoke all on function private.preparar_uniao_lavagens(uuid[]),
  private.juntar_lavagens(uuid[],numeric,text),public.preparar_uniao_lavagens(uuid[]),
  public.juntar_lavagens(uuid[],numeric,text) from public,anon;
grant execute on function private.preparar_uniao_lavagens(uuid[]),
  private.juntar_lavagens(uuid[],numeric,text),public.preparar_uniao_lavagens(uuid[]),
  public.juntar_lavagens(uuid[],numeric,text) to authenticated;

commit;
