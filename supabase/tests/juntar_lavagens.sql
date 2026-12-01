-- Executar após a migração. Todos os dados de teste são desfeitos no ROLLBACK.
begin;
select set_config('request.jwt.claims',(select json_build_object('sub',user_id,'role','authenticated')::text
  from private.app_usuario where ativo limit 1),true);

do $$
declare
  c uuid;
  outro uuid;
  tipo uuid;
  a uuid;
  b uuid;
  d uuid;
  i uuid;
  retida uuid;
  pg uuid;
  destino uuid;
  previa jsonb;
  p public.pedido;
  rejeitou boolean;
begin
  insert into public.cliente(nome) values ('TESTE TEMPORÁRIO UNIÃO') returning id into c;
  insert into public.cliente(nome) values ('TESTE TEMPORÁRIO OUTRO CLIENTE') returning id into outro;
  select id into tipo from public.tipo_peca limit 1;

  insert into public.pedido(cliente_id,data_pedido,peso_kg,preco_por_kg,status,foto_drive_id)
    values(c,'2026-12-01',2,10,'em_lavagem','foto-a') returning id into a;
  insert into public.pedido(cliente_id,data_pedido,peso_kg,preco_por_kg,status,foto_drive_id)
    values(c,'2026-12-02',1.5,10,'em_lavagem','foto-b') returning id into b;
  insert into public.item_pedido(pedido_id,tipo_peca_id,quantidade,pecas)
    values(b,tipo,1,'[{"id_peca":"TESTE-01","conferido":true}]') returning id into i;
  insert into public.pagamento(pedido_id,valor,forma,data) values(b,10,'pix','2026-12-02') returning id into pg;
  insert into public.peca_retida(pedido_origem_id,item_origem_id,indice_origem,cliente_id,tipo_peca_id,
    numero,tipo_nome,cliente_nome,data_origem,estado,pedido_remessa_id)
    values(a,i,0,c,tipo,'TESTE-01','Teste','Teste','2026-12-02','em_remessa',b) returning id into retida;
  previa := public.preparar_uniao_lavagens(array[a,b]);
  assert (previa->>'valor_sugerido')::numeric = 35, '20 + 15 devem sugerir 35 antes do mínimo';
  assert (previa->>'valor_separado')::numeric = 80, 'Separadas custam dois mínimos';
  destino := public.juntar_lavagens(array[a,b],35,previa->>'assinatura');
  select * into p from public.pedido where id=destino;
  assert destino<>a and destino<>b and p.peso_kg=3.5 and p.preco_fixo=35 and p.pagamento_status='em_andamento';
  assert greatest(40,p.preco_fixo+p.adicional_pecas-p.desconto_valor)=40, 'Mínimo aplicado uma vez';
  assert (select pedido_id=destino and pecas->0->>'id_peca'='TESTE-01' and (pecas->0->>'conferido')::boolean
    from public.item_pedido where id=i), 'Peça e conferência preservadas';
  assert (select pedido_id=destino and data='2026-12-02' and valor=10 from public.pagamento where id=pg), 'Pagamento preservado';
  assert (select pedido_remessa_id=destino and estado='em_remessa' and pedido_origem_id=a
    from public.peca_retida where id=retida), 'Manchas não devem voltar para prontas na união';
  assert (select deletado_em is not null and pedido_unificado_id=destino from public.pedido where id=b), 'Sem cobrança duplicada';
  assert jsonb_array_length(p.lavagens_agrupadas)=2 and p.lavagens_agrupadas->1->>'foto_drive_id'='foto-b', 'Histórico preservado';

  -- Uma repetição após resposta perdida não pode cobrar nem mover peças novamente.
  rejeitou := false;
  begin perform public.juntar_lavagens(array[a,b],35,previa->>'assinatura');
  exception when others then rejeitou := true; end;
  assert rejeitou, 'Repetição precisa ser rejeitada';
  a := destino;

  -- Reunir novamente conserva as datas originais, sem duplicar os snapshots.
  insert into public.pedido(cliente_id,data_pedido,peso_kg,preco_por_kg,status)
    values(c,'2026-12-03',1,10,'em_lavagem') returning id into d;
  previa := public.preparar_uniao_lavagens(array[a,d]);
  assert (previa->>'valor_sugerido')::numeric=45;
  destino := public.juntar_lavagens(array[a,d],45,previa->>'assinatura');
  select * into p from public.pedido where id=destino;
  assert p.preco_fixo=45 and p.peso_kg=4.5 and jsonb_array_length(p.lavagens_agrupadas)=3;
  perform public.registrar_pagamento(destino,35,'pix');
  assert (select pagamento_status='pago' from public.pedido where id=destino), 'Pagamento posterior usa o total unido';

  -- Descontos, adicionais e preços diferentes são somados sem mínimos individuais.
  insert into public.pedido(cliente_id,peso_kg,preco_por_kg,adicional_pecas,desconto_tipo,desconto_valor)
    values(c,2,10,5,'percentual',10) returning id into a;
  insert into public.pedido(cliente_id,peso_kg,preco_fixo,adicional_pecas,desconto_tipo,desconto_valor)
    values(c,1,20,10,'fixo',5) returning id into b;
  previa := public.preparar_uniao_lavagens(array[a,b]);
  assert (previa->>'valor_sugerido')::numeric=47.5;
  destino := public.juntar_lavagens(array[a,b],47.5,previa->>'assinatura');
  select * into p from public.pedido where id=destino;
  assert p.preco_fixo+p.adicional_pecas-p.desconto_valor=47.5 and p.adicional_pecas=15;

  -- Proteções: valor alterado após a prévia, cliente distinto, etapa distinta, pago e total pago excessivo.
  insert into public.pedido(cliente_id,peso_kg,preco_por_kg) values(c,2,10) returning id into a;
  insert into public.pedido(cliente_id,peso_kg,preco_por_kg) values(c,1.5,10) returning id into b;
  previa := public.preparar_uniao_lavagens(array[a,b]);
  update public.pedido set peso_kg=3 where id=b;
  rejeitou := false;
  begin perform public.juntar_lavagens(array[a,b],35,previa->>'assinatura');
  exception when others then rejeitou := sqlerrm like 'As lavagens mudaram%'; end;
  assert rejeitou, 'Prévia obsoleta rejeitada';
  update public.pedido set cliente_id=outro where id=b;
  rejeitou := false;
  begin perform public.preparar_uniao_lavagens(array[a,b]);
  exception when others then rejeitou := sqlerrm like '%mesmo cliente%'; end;
  assert rejeitou;
  update public.pedido set cliente_id=c,status='entregue' where id=b;
  rejeitou := false;
  begin perform public.preparar_uniao_lavagens(array[a,b]);
  exception when others then rejeitou := sqlerrm like '%mesma etapa%'; end;
  assert rejeitou;
  update public.pedido set status='recebido',pagamento_status='pago' where id=b;
  rejeitou := false;
  begin perform public.preparar_uniao_lavagens(array[a,b]);
  exception when others then rejeitou := sqlerrm like '%pagamento em aberto%'; end;
  assert rejeitou;
  update public.pedido set pagamento_status='em_andamento' where id=b;
  insert into public.pagamento(pedido_id,valor,forma) values(b,50,'pix');
  previa := public.preparar_uniao_lavagens(array[a,b]);
  rejeitou := false;
  begin perform public.juntar_lavagens(array[a,b],35,previa->>'assinatura');
  exception when others then rejeitou := sqlerrm like '%já pago ultrapassa%'; end;
  assert rejeitou;
  assert (select deletado_em is null from public.pedido where id=b), 'Falha não pode alterar origens';
  perform set_config('teste.uniao_resultado','Todos os cenários financeiros e de preservação passaram.',true);
end $$;
select current_setting('teste.uniao_resultado') as resultado;

-- Exercita as chamadas públicas com o mesmo papel usado pelo aplicativo.
do $$
declare c uuid; a uuid; b uuid;
begin
  insert into public.cliente(nome) values ('TESTE TEMPORÁRIO ACESSO UNIÃO') returning id into c;
  insert into public.pedido(cliente_id,peso_kg,preco_por_kg) values(c,2,10) returning id into a;
  insert into public.pedido(cliente_id,peso_kg,preco_por_kg) values(c,1.5,10) returning id into b;
  perform set_config('teste.uniao_ids',json_build_array(a,b)::text,true);
end $$;
set local role authenticated;
do $$
declare ids uuid[]; previa jsonb; destino uuid; rejeitou boolean := false;
begin
  select array_agg(x::uuid) into ids from jsonb_array_elements_text(current_setting('teste.uniao_ids')::jsonb) x;
  previa := public.preparar_uniao_lavagens(ids);
  destino := public.juntar_lavagens(ids,35,previa->>'assinatura');
  assert (select peso_kg=3.5 and preco_fixo=35 from public.pedido where id=destino), 'Acesso do aplicativo';
  perform set_config('request.jwt.claims','{}',true);
  begin perform public.preparar_uniao_lavagens(ids);
  exception when others then rejeitou := sqlerrm like '%não autorizado%'; end;
  assert rejeitou, 'Sessão sem usuário não pode juntar';
end $$;
reset role;
select 'Chamadas autorizadas e bloqueio sem sessão passaram.' as acesso;
rollback;
