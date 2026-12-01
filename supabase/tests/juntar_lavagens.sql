-- Executar após a migração. Todos os dados de teste são desfeitos no ROLLBACK.
begin;
select set_config('request.jwt.claims',(select json_build_object('sub',user_id,'role','authenticated')::text
  from private.app_usuario where ativo limit 1),true);

do $$
declare
  c uuid;
  outro uuid;
  tipo uuid;
  tipo2 uuid;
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

  -- Etapas e valores livres; soma por tipo sem perder peças nem conferências.
  select id into tipo2 from public.tipo_peca where id<>tipo limit 1;
  assert tipo2 is not null, 'O teste usa dois tipos de peça';
  insert into public.pedido(cliente_id,data_pedido,peso_kg,preco_fixo,status,entregue_em)
    values(c,'2026-11-28',2,65,'entregue',now()) returning id into a;
  insert into public.pedido(cliente_id,data_pedido,peso_kg,preco_fixo,status)
    values(c,'2026-11-29',3,80,'pronto') returning id into b;
  insert into public.pedido(cliente_id,data_pedido,peso_kg,preco_por_kg,status)
    values(c,'2026-12-01',1,20,'em_lavagem') returning id into d;
  insert into public.item_pedido(pedido_id,tipo_peca_id,quantidade,pecas)
    values(a,tipo,3,'[{"id_peca":"A1","conferido":true},{"id_peca":"A2","conferido":true},{"id_peca":"A3","conferido":true}]') returning id into i;
  insert into public.item_pedido(pedido_id,tipo_peca_id,quantidade) values(b,tipo,5),(b,tipo2,2),(d,tipo,1);
  previa := public.preparar_uniao_lavagens(array[a,b,d]);
  assert (previa->>'valor_sugerido')::numeric=165 and previa->>'status_resultante'='em_lavagem';
  assert (select (x->>'quantidade')::int=9 from jsonb_array_elements(previa->'pecas') x where x->>'tipo_peca_id'=tipo::text);
  assert (select (x->>'quantidade')::int=2 from jsonb_array_elements(previa->'pecas') x where x->>'tipo_peca_id'=tipo2::text);
  update public.item_pedido set quantidade=4 where id=i;
  rejeitou := false;
  begin perform public.juntar_lavagens(array[a,b,d],165,previa->>'assinatura');
  exception when others then rejeitou := sqlerrm like 'As lavagens mudaram%'; end;
  assert rejeitou, 'Peças alteradas após a prévia exigem nova conferência';
  update public.item_pedido set quantidade=3 where id=i;
  previa := public.preparar_uniao_lavagens(array[a,b,d]);
  destino := public.juntar_lavagens(array[a,b,d],165,previa->>'assinatura');
  select * into p from public.pedido where id=destino;
  assert p.status='em_lavagem' and p.entregue_em is null and p.peso_kg=6 and p.preco_fixo=165;
  assert (select sum(quantidade)=9 from public.item_pedido where pedido_id=destino and tipo_peca_id=tipo);
  assert (select sum(quantidade)=2 from public.item_pedido where pedido_id=destino and tipo_peca_id=tipo2);
  assert (select count(*)=4 and sum(quantidade)=11 from public.item_pedido where pedido_id=destino);
  assert (select pecas->0->>'id_peca'='A1' and (pecas->2->>'conferido')::boolean from public.item_pedido where id=i);

  -- Proteções: valor alterado após a prévia, cliente distinto, pago e total pago excessivo.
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
  previa := public.preparar_uniao_lavagens(array[a,b]);
  assert previa->>'status_resultante'='recebido', 'Etapas distintas são permitidas';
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
