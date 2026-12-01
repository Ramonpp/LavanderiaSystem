begin;

create or replace function private.juntar_lavagens(p_ids uuid[],p_valor numeric,p_assinatura text)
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
  -- Um novo pedido evita que uma peça retida passe a ter a própria remessa como origem.
  insert into public.pedido(cliente_id,data_pedido,status,peso_kg,preco_fixo,
    foto_drive_id,foto_entrega_drive_id,entrega_mensagem_enviada_em)
  select cliente_id,data_pedido,status,0,0,foto_drive_id,foto_entrega_drive_id,entrega_mensagem_enviada_em
  from public.pedido where id = any(p_ids) order by data_pedido,id limit 1
  returning id into v_destino;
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

commit;
