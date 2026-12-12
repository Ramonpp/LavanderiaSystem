begin;

create table public.pluggy_configuracao (
  id boolean primary key default true check (id),
  auto_conciliar boolean not null default true,
  auto_conciliar_a_partir_de timestamptz not null default now(),
  chave_cron text not null default (gen_random_uuid()::text || gen_random_uuid()::text),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create table public.pluggy_webhook_evento (
  event_id text primary key,
  event_type text not null,
  item_id text,
  account_id text,
  payload jsonb not null,
  status text not null default 'recebido'
    check (status in ('recebido', 'processando', 'processado', 'ignorado', 'erro')),
  tentativas integer not null default 0 check (tentativas >= 0),
  erro text,
  proxima_tentativa_em timestamptz,
  recebido_em timestamptz not null default now(),
  processado_em timestamptz,
  atualizado_em timestamptz not null default now()
);

create index pluggy_webhook_evento_pendentes_idx
  on public.pluggy_webhook_evento (status, proxima_tentativa_em, recebido_em)
  where status in ('recebido', 'erro');

create table public.pluggy_transacao (
  id text primary key,
  item_id text,
  account_id text not null,
  provider_id text,
  referencia text,
  tipo text,
  status_bancario text,
  operacao_tipo text,
  metodo_pagamento text,
  valor numeric(14, 2) not null,
  moeda text,
  data_transacao timestamptz not null,
  descricao text,
  pagador_nome text,
  pagador_documento text,
  dados jsonb not null,
  conciliacao_status text not null default 'recebida'
    check (conciliacao_status in (
      'recebida', 'aguardando_liquidacao', 'ignorada', 'revisao', 'conciliada', 'removida'
    )),
  conciliacao_motivo text,
  cliente_id uuid references public.cliente(id),
  criada_pluggy_em timestamptz,
  atualizada_pluggy_em timestamptz,
  recebido_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create index pluggy_transacao_revisao_idx
  on public.pluggy_transacao (conciliacao_status, data_transacao desc);
create index pluggy_transacao_pagador_documento_idx
  on public.pluggy_transacao (pagador_documento)
  where pagador_documento is not null;
create index pluggy_transacao_account_id_idx
  on public.pluggy_transacao (account_id, data_transacao desc);

create table public.pluggy_pagamento_alocacao (
  transacao_id text not null references public.pluggy_transacao(id) on delete restrict,
  pagamento_id uuid not null unique references public.pagamento(id) on delete restrict,
  pedido_id uuid not null references public.pedido(id) on delete restrict,
  valor numeric(14, 2) not null check (valor > 0),
  criado_em timestamptz not null default now(),
  primary key (transacao_id, pedido_id)
);

alter table public.pluggy_configuracao enable row level security;
alter table public.pluggy_webhook_evento enable row level security;
alter table public.pluggy_transacao enable row level security;
alter table public.pluggy_pagamento_alocacao enable row level security;

revoke all on table public.pluggy_configuracao from public, anon, authenticated;
revoke all on table public.pluggy_webhook_evento from public, anon, authenticated;
revoke all on table public.pluggy_transacao from public, anon, authenticated;
revoke all on table public.pluggy_pagamento_alocacao from public, anon, authenticated;
grant all on table public.pluggy_configuracao to service_role;
grant all on table public.pluggy_webhook_evento to service_role;
grant all on table public.pluggy_transacao to service_role;
grant all on table public.pluggy_pagamento_alocacao to service_role;

insert into public.pluggy_configuracao (id)
values (true)
on conflict (id) do nothing;

create or replace function private.normalizar_texto_pluggy(p_texto text)
returns text
language sql
immutable
strict
set search_path = ''
as $$
  select regexp_replace(
    translate(
      lower(trim(p_texto)),
      'áàâãäéèêëíìîïóòôõöúùûüçñ',
      'aaaaaeeeeiiiiooooouuuucn'
    ),
    '[^a-z0-9]+',
    '',
    'g'
  );
$$;

revoke all on function private.normalizar_texto_pluggy(text) from public, anon, authenticated;
grant usage on schema private to service_role;
grant execute on function private.normalizar_texto_pluggy(text) to service_role;

create or replace function public.pluggy_claim_eventos(p_limite integer default 10)
returns setof public.pluggy_webhook_evento
language sql
security invoker
set search_path = ''
as $$
  with candidatos as (
    select e.event_id
    from public.pluggy_webhook_evento e
    where (
        e.status in ('recebido', 'erro')
        or (e.status = 'processando' and e.atualizado_em <= now() - interval '10 minutes')
      )
      and e.tentativas < 8
      and (e.proxima_tentativa_em is null or e.proxima_tentativa_em <= now())
    order by e.recebido_em
    for update skip locked
    limit greatest(1, least(coalesce(p_limite, 10), 50))
  )
  update public.pluggy_webhook_evento e
  set status = 'processando',
      tentativas = e.tentativas + 1,
      erro = null,
      atualizado_em = now()
  from candidatos c
  where e.event_id = c.event_id
  returning e.*;
$$;

revoke all on function public.pluggy_claim_eventos(integer) from public, anon, authenticated;
grant execute on function public.pluggy_claim_eventos(integer) to service_role;

create or replace function public.pluggy_conciliar_transacao(
  p_transacao jsonb,
  p_item_id text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id text := nullif(trim(p_transacao ->> 'id'), '');
  v_account_id text := nullif(trim(p_transacao ->> 'accountId'), '');
  v_provider_id text := nullif(trim(p_transacao ->> 'providerId'), '');
  v_referencia text := nullif(trim(coalesce(
    p_transacao #>> '{paymentData,referenceNumber}',
    p_transacao #>> '{paymentData,receiverReferenceId}',
    p_transacao ->> 'providerCode'
  )), '');
  v_tipo text := upper(coalesce(nullif(trim(p_transacao ->> 'type'), ''), ''));
  v_status text := upper(coalesce(nullif(trim(p_transacao ->> 'status'), ''), ''));
  v_operacao text := upper(coalesce(nullif(trim(p_transacao ->> 'operationType'), ''), ''));
  v_metodo text := upper(coalesce(nullif(trim(p_transacao #>> '{paymentData,paymentMethod}'), ''), ''));
  v_moeda text := upper(coalesce(nullif(trim(p_transacao ->> 'currencyCode'), ''), ''));
  v_valor numeric(14, 2);
  v_data timestamptz;
  v_criada_em timestamptz;
  v_atualizada_em timestamptz;
  v_pagador_nome text := nullif(trim(p_transacao #>> '{paymentData,payer,name}'), '');
  v_pagador_documento text := nullif(regexp_replace(coalesce(
    p_transacao #>> '{paymentData,payer,documentNumber,value}',
    p_transacao #>> '{paymentData,payer,documentNumber}'
  ), '[^0-9]+', '', 'g'), '');
  v_cliente_id uuid;
  v_clientes integer := 0;
  v_total_divida numeric(14, 2) := 0;
  v_restante numeric(14, 2);
  v_alocar numeric(14, 2);
  v_pagamento_id uuid;
  v_pagamentos_ids jsonb := '[]'::jsonb;
  v_config public.pluggy_configuracao%rowtype;
  v_pedido record;
  v_ja_alocada numeric(14, 2);
begin
  if v_id is null or v_account_id is null then
    raise exception 'Transação Pluggy sem id ou accountId';
  end if;

  begin
    v_valor := round((p_transacao ->> 'amount')::numeric, 2);
    v_data := (p_transacao ->> 'date')::timestamptz;
    v_criada_em := nullif(p_transacao ->> 'createdAt', '')::timestamptz;
    v_atualizada_em := nullif(p_transacao ->> 'updatedAt', '')::timestamptz;
  exception when others then
    raise exception 'Transação Pluggy com valor ou data inválidos';
  end;

  perform pg_advisory_xact_lock(hashtextextended(v_id, 9917));

  insert into public.pluggy_transacao (
    id, item_id, account_id, provider_id, referencia, tipo, status_bancario,
    operacao_tipo, metodo_pagamento, valor, moeda, data_transacao, descricao,
    pagador_nome, pagador_documento, dados, criada_pluggy_em, atualizada_pluggy_em
  ) values (
    v_id, nullif(trim(p_item_id), ''), v_account_id, v_provider_id, v_referencia,
    v_tipo, v_status, v_operacao, v_metodo, v_valor, v_moeda, v_data,
    nullif(trim(coalesce(p_transacao ->> 'descriptionRaw', p_transacao ->> 'description')), ''),
    v_pagador_nome, v_pagador_documento, p_transacao, v_criada_em, v_atualizada_em
  )
  on conflict (id) do update set
    item_id = coalesce(excluded.item_id, public.pluggy_transacao.item_id),
    account_id = excluded.account_id,
    provider_id = excluded.provider_id,
    referencia = excluded.referencia,
    tipo = excluded.tipo,
    status_bancario = excluded.status_bancario,
    operacao_tipo = excluded.operacao_tipo,
    metodo_pagamento = excluded.metodo_pagamento,
    valor = excluded.valor,
    moeda = excluded.moeda,
    data_transacao = excluded.data_transacao,
    descricao = excluded.descricao,
    pagador_nome = excluded.pagador_nome,
    pagador_documento = excluded.pagador_documento,
    dados = excluded.dados,
    criada_pluggy_em = excluded.criada_pluggy_em,
    atualizada_pluggy_em = excluded.atualizada_pluggy_em,
    atualizado_em = now();

  select coalesce(sum(a.valor), 0)
  into v_ja_alocada
  from public.pluggy_pagamento_alocacao a
  where a.transacao_id = v_id;

  if v_ja_alocada > 0 then
    if v_status <> 'POSTED' then
      update public.pluggy_transacao
      set conciliacao_status = 'revisao',
          conciliacao_motivo = 'Transação já conciliada deixou de estar POSTED',
          atualizado_em = now()
      where id = v_id;
      return jsonb_build_object('status', 'revisao', 'motivo', 'status_bancario_alterado');
    end if;
    return jsonb_build_object('status', 'ja_conciliada', 'valor_alocado', v_ja_alocada);
  end if;

  select * into v_config from public.pluggy_configuracao where id = true;

  if not coalesce(v_config.auto_conciliar, false) then
    update public.pluggy_transacao
    set conciliacao_status = 'revisao', conciliacao_motivo = 'Conciliação automática desativada', atualizado_em = now()
    where id = v_id;
    return jsonb_build_object('status', 'revisao', 'motivo', 'auto_conciliacao_desativada');
  end if;

  if (v_data at time zone 'America/Sao_Paulo')::date <
     (v_config.auto_conciliar_a_partir_de at time zone 'America/Sao_Paulo')::date then
    update public.pluggy_transacao
    set conciliacao_status = 'ignorada', conciliacao_motivo = 'Transação anterior à ativação da integração', atualizado_em = now()
    where id = v_id;
    return jsonb_build_object('status', 'ignorada', 'motivo', 'anterior_ativacao');
  end if;

  if v_tipo <> 'CREDIT' then
    update public.pluggy_transacao
    set conciliacao_status = 'ignorada', conciliacao_motivo = 'Não é uma entrada de dinheiro', atualizado_em = now()
    where id = v_id;
    return jsonb_build_object('status', 'ignorada', 'motivo', 'nao_credito');
  end if;

  if v_status <> 'POSTED' then
    update public.pluggy_transacao
    set conciliacao_status = 'aguardando_liquidacao', conciliacao_motivo = 'Aguardando status POSTED', atualizado_em = now()
    where id = v_id;
    return jsonb_build_object('status', 'aguardando_liquidacao');
  end if;

  if v_moeda <> 'BRL' or v_valor <= 0 then
    update public.pluggy_transacao
    set conciliacao_status = 'revisao', conciliacao_motivo = 'Moeda ou valor inválido para baixa automática', atualizado_em = now()
    where id = v_id;
    return jsonb_build_object('status', 'revisao', 'motivo', 'valor_ou_moeda');
  end if;

  if v_operacao <> 'PIX' and v_metodo <> 'PIX' then
    update public.pluggy_transacao
    set conciliacao_status = 'ignorada', conciliacao_motivo = 'Entrada não identificada como PIX', atualizado_em = now()
    where id = v_id;
    return jsonb_build_object('status', 'ignorada', 'motivo', 'nao_pix');
  end if;

  if v_pagador_documento is not null and length(v_pagador_documento) >= 11 then
    select count(*), min(c.id::text)::uuid
    into v_clientes, v_cliente_id
    from public.cliente c
    where c.ativo
      and c.deletado_em is null
      and regexp_replace(coalesce(c.documento, ''), '[^0-9]+', '', 'g') = v_pagador_documento;
  end if;

  if v_clientes = 0 and v_pagador_nome is not null and length(private.normalizar_texto_pluggy(v_pagador_nome)) >= 5 then
    select count(*), min(c.id::text)::uuid
    into v_clientes, v_cliente_id
    from public.cliente c
    where c.ativo
      and c.deletado_em is null
      and private.normalizar_texto_pluggy(c.nome) = private.normalizar_texto_pluggy(v_pagador_nome);
  end if;

  if v_clientes <> 1 or v_cliente_id is null then
    update public.pluggy_transacao
    set conciliacao_status = 'revisao',
        conciliacao_motivo = case when v_clientes > 1 then 'Mais de um cliente corresponde ao pagador' else 'Pagador não corresponde a um cliente ativo' end,
        atualizado_em = now()
    where id = v_id;
    return jsonb_build_object('status', 'revisao', 'motivo', case when v_clientes > 1 then 'cliente_ambiguo' else 'cliente_nao_encontrado' end);
  end if;

  select coalesce(sum(s.saldo), 0)
  into v_total_divida
  from (
    select greatest(
      0,
      greatest(
        40,
        greatest(
          0,
          ((case when p.preco_fixo is not null then p.preco_fixo else p.peso_kg * coalesce(p.preco_por_kg, 0) end)
            + coalesce(p.adicional_pecas, 0)) -
          (case
            when p.desconto_tipo = 'percentual' then
              ((case when p.preco_fixo is not null then p.preco_fixo else p.peso_kg * coalesce(p.preco_por_kg, 0) end)
                + coalesce(p.adicional_pecas, 0)) * coalesce(p.desconto_valor, 0) / 100
            when p.desconto_tipo = 'fixo' then coalesce(p.desconto_valor, 0)
            else 0
          end)
        )
      ) - coalesce((
        select sum(pg.valor) from public.pagamento pg
        where pg.pedido_id = p.id and pg.estornado_em is null
      ), 0)
    ) as saldo
    from public.pedido p
    where p.cliente_id = v_cliente_id
      and p.deletado_em is null
      and p.status <> 'cancelado'
  ) s;

  if v_total_divida <= 0 then
    update public.pluggy_transacao
    set conciliacao_status = 'revisao', conciliacao_motivo = 'Cliente não possui saldo em aberto', cliente_id = v_cliente_id, atualizado_em = now()
    where id = v_id;
    return jsonb_build_object('status', 'revisao', 'motivo', 'sem_divida', 'cliente_id', v_cliente_id);
  end if;

  if v_valor > v_total_divida + 0.01 then
    update public.pluggy_transacao
    set conciliacao_status = 'revisao', conciliacao_motivo = 'PIX maior que o saldo total do cliente', cliente_id = v_cliente_id, atualizado_em = now()
    where id = v_id;
    return jsonb_build_object('status', 'revisao', 'motivo', 'valor_maior_que_divida', 'cliente_id', v_cliente_id);
  end if;

  v_restante := v_valor;

  for v_pedido in
    select p.id, p.data_pedido, calc.total_pedido,
      greatest(0, calc.total_pedido - coalesce(pg.total_pago, 0)) as saldo
    from public.pedido p
    cross join lateral (
      select greatest(
        40,
        greatest(
          0,
          ((case when p.preco_fixo is not null then p.preco_fixo else p.peso_kg * coalesce(p.preco_por_kg, 0) end)
            + coalesce(p.adicional_pecas, 0)) -
          (case
            when p.desconto_tipo = 'percentual' then
              ((case when p.preco_fixo is not null then p.preco_fixo else p.peso_kg * coalesce(p.preco_por_kg, 0) end)
                + coalesce(p.adicional_pecas, 0)) * coalesce(p.desconto_valor, 0) / 100
            when p.desconto_tipo = 'fixo' then coalesce(p.desconto_valor, 0)
            else 0
          end)
        )
      )::numeric(14, 2) as total_pedido
    ) calc
    left join lateral (
      select coalesce(sum(pg.valor), 0)::numeric(14, 2) as total_pago
      from public.pagamento pg
      where pg.pedido_id = p.id and pg.estornado_em is null
    ) pg on true
    where p.cliente_id = v_cliente_id
      and p.deletado_em is null
      and p.status <> 'cancelado'
      and calc.total_pedido - coalesce(pg.total_pago, 0) > 0.009
    order by p.data_pedido, p.criado_em, p.id
    for update of p
  loop
    exit when v_restante <= 0.009;
    v_alocar := least(v_restante, v_pedido.saldo);

    insert into public.pagamento (
      pedido_id, valor, data, forma, observacoes, registrado_por
    ) values (
      v_pedido.id,
      v_alocar,
      (v_data at time zone 'America/Sao_Paulo')::date,
      'pix'::public.cliente_forma_pagamento,
      concat(
        'PIX confirmado automaticamente pela Pluggy',
        case when v_pagador_nome is not null then ' · Pagador: ' || v_pagador_nome else '' end,
        ' · Transação: ', v_id
      ),
      null
    )
    returning id into v_pagamento_id;

    insert into public.pluggy_pagamento_alocacao (transacao_id, pagamento_id, pedido_id, valor)
    values (v_id, v_pagamento_id, v_pedido.id, v_alocar);

    update public.pedido p
    set pagamento_status = case
      when coalesce((
        select sum(pg.valor) from public.pagamento pg
        where pg.pedido_id = p.id and pg.estornado_em is null
      ), 0) >= v_pedido.total_pedido then 'pago'::public.pedido_pagamento_status
      else 'em_andamento'::public.pedido_pagamento_status
    end
    where p.id = v_pedido.id;

    v_pagamentos_ids := v_pagamentos_ids || to_jsonb(v_pagamento_id::text);
    v_restante := round(v_restante - v_alocar, 2);
  end loop;

  if v_restante > 0.009 then
    raise exception 'Não foi possível alocar todo o valor da transação';
  end if;

  update public.pluggy_transacao
  set conciliacao_status = 'conciliada',
      conciliacao_motivo = 'PIX alocado automaticamente nas cobranças mais antigas',
      cliente_id = v_cliente_id,
      atualizado_em = now()
  where id = v_id;

  return jsonb_build_object(
    'status', 'conciliada',
    'cliente_id', v_cliente_id,
    'valor', v_valor,
    'pagamentos', v_pagamentos_ids
  );
end;
$$;

revoke all on function public.pluggy_conciliar_transacao(jsonb, text) from public, anon, authenticated;
grant execute on function public.pluggy_conciliar_transacao(jsonb, text) to service_role;

create or replace function public.pluggy_conciliar_transacoes(
  p_transacoes jsonb,
  p_item_id text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_transacao jsonb;
  v_resultado jsonb;
  v_processadas integer := 0;
  v_erros jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_transacoes) <> 'array' then
    raise exception 'p_transacoes deve ser um array JSON';
  end if;

  for v_transacao in select value from jsonb_array_elements(p_transacoes)
  loop
    begin
      v_resultado := public.pluggy_conciliar_transacao(v_transacao, p_item_id);
      v_processadas := v_processadas + 1;
    exception when others then
      v_erros := v_erros || jsonb_build_array(jsonb_build_object(
        'id', v_transacao ->> 'id',
        'erro', sqlerrm
      ));
    end;
  end loop;

  return jsonb_build_object(
    'processadas', v_processadas,
    'erros', v_erros,
    'quantidade_erros', jsonb_array_length(v_erros)
  );
end;
$$;

revoke all on function public.pluggy_conciliar_transacoes(jsonb, text) from public, anon, authenticated;
grant execute on function public.pluggy_conciliar_transacoes(jsonb, text) to service_role;

create or replace function public.pluggy_marcar_transacoes_removidas(p_ids text[])
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_total integer;
begin
  update public.pluggy_transacao t
  set conciliacao_status = case
        when exists (
          select 1 from public.pluggy_pagamento_alocacao a where a.transacao_id = t.id
        ) then 'revisao'
        else 'removida'
      end,
      conciliacao_motivo = case
        when exists (
          select 1 from public.pluggy_pagamento_alocacao a where a.transacao_id = t.id
        ) then 'Transação removida na Pluggy após gerar pagamento; exige conferência manual'
        else 'Transação removida pela Pluggy'
      end,
      atualizado_em = now()
  where t.id = any(coalesce(p_ids, array[]::text[]));

  get diagnostics v_total = row_count;
  return v_total;
end;
$$;

revoke all on function public.pluggy_marcar_transacoes_removidas(text[]) from public, anon, authenticated;
grant execute on function public.pluggy_marcar_transacoes_removidas(text[]) to service_role;

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema extensions;

do $$
declare
  v_job_id bigint;
begin
  select jobid into v_job_id from cron.job where jobname = 'pluggy-processar-eventos';
  if v_job_id is not null then perform cron.unschedule(v_job_id); end if;
end $$;

select cron.schedule(
  'pluggy-processar-eventos',
  '* * * * *',
  $cron$
    select net.http_post(
      url := 'https://rdptufttwbgcckwledwx.supabase.co/functions/v1/pluggy-webhook',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-pluggy-worker-secret', (select chave_cron from public.pluggy_configuracao where id = true)
      ),
      body := '{"action":"process_pending"}'::jsonb,
      timeout_milliseconds := 10000
    );
  $cron$
);

commit;
