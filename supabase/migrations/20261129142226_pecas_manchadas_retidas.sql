create table public.peca_retida (
  id uuid primary key default gen_random_uuid(),
  pedido_origem_id uuid not null references public.pedido(id),
  item_origem_id uuid references public.item_pedido(id) on delete set null,
  indice_origem integer not null check (indice_origem >= 0),
  cliente_id uuid not null references public.cliente(id),
  tipo_peca_id uuid not null references public.tipo_peca(id),
  numero text not null check (length(trim(numero)) between 1 and 100),
  tipo_nome text not null,
  cliente_nome text not null,
  condominio text,
  bloco text,
  apartamento text,
  data_origem date not null,
  local_guardado text not null default 'Área de manchadas',
  observacoes text,
  estado text not null default 'manchada' check (estado in ('manchada','pronta','em_remessa','entregue','cancelada')),
  pedido_remessa_id uuid references public.pedido(id),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  entregue_em timestamptz,
  check (pedido_remessa_id is null or pedido_remessa_id <> pedido_origem_id)
);
create unique index peca_retida_origem_unica on public.peca_retida(item_origem_id, indice_origem)
where estado <> 'cancelada';
create index peca_retida_cliente_estado_idx on public.peca_retida(cliente_id,estado);
create index peca_retida_remessa_idx on public.peca_retida(pedido_remessa_id);
create index peca_retida_origem_idx on public.peca_retida(pedido_origem_id);
create index peca_retida_tipo_idx on public.peca_retida(tipo_peca_id);
alter table public.peca_retida enable row level security;
revoke all on public.peca_retida from public, anon, authenticated;
grant select on public.peca_retida to authenticated;
create policy leitura_retidas_autorizada on public.peca_retida for select to authenticated
using ((select private.usuario_autorizado()));

create function private.separar_manchada(p_item uuid, p_indice integer, p_numero text, p_local text, p_observacoes text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  item public.item_pedido;
  pedido public.pedido;
  cliente public.cliente;
  resultado uuid;
begin
  if auth.uid() is null or not private.usuario_autorizado() then raise exception 'Acesso não autorizado'; end if;
  select p.* into pedido from public.pedido p join public.item_pedido i on i.pedido_id=p.id where i.id=p_item for update of p;
  select * into item from public.item_pedido where id=p_item for update;
  if item.id is null or pedido.status <> 'em_lavagem' or pedido.deletado_em is not null then raise exception 'Pedido não está em lavagem'; end if;
  if p_indice is null or p_indice < 0 or p_indice >= item.quantidade then raise exception 'Peça inválida'; end if;
  if p_numero is null or length(trim(p_numero)) not between 1 and 100 then raise exception 'Informe a numeração da peça'; end if;
  select id into resultado from public.peca_retida where item_origem_id=p_item and indice_origem=p_indice and estado <> 'cancelada';
  if resultado is not null then return resultado; end if;
  select * into cliente from public.cliente where id=pedido.cliente_id;
  insert into public.peca_retida(pedido_origem_id,item_origem_id,indice_origem,cliente_id,tipo_peca_id,numero,tipo_nome,cliente_nome,condominio,bloco,apartamento,data_origem,local_guardado,observacoes)
  select pedido.id,item.id,p_indice,cliente.id,item.tipo_peca_id,trim(p_numero),t.nome,cliente.nome,cliente.condominio,cliente.bloco,cliente.apartamento,pedido.data_pedido,
    coalesce(nullif(trim(p_local),''),'Área de manchadas'),nullif(trim(p_observacoes),'')
  from public.tipo_peca t where t.id=item.tipo_peca_id returning id into resultado;
  return resultado;
end;
$$;

create function private.conferir_peca_lavagem(p_item uuid, p_indice integer, p_conferido boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare item public.item_pedido; pedido public.pedido; v_pecas jsonb;
begin
  if auth.uid() is null or not private.usuario_autorizado() then raise exception 'Acesso não autorizado'; end if;
  select p.* into pedido from public.pedido p join public.item_pedido i on i.pedido_id=p.id where i.id=p_item for update of p;
  select * into item from public.item_pedido where id=p_item for update;
  if item.id is null or pedido.status <> 'em_lavagem' or pedido.deletado_em is not null then raise exception 'Pedido não está em lavagem'; end if;
  if p_indice is null or p_indice < 0 or p_indice >= item.quantidade or p_conferido is null then raise exception 'Peça inválida'; end if;
  if exists(select 1 from public.peca_retida where item_origem_id=p_item and indice_origem=p_indice and estado <> 'cancelada') then raise exception 'Esta peça está separada no controle de manchadas'; end if;
  select jsonb_agg(coalesce(item.pecas->s.indice,jsonb_build_object('id_peca','Sem ID','conferido',false)) order by s.indice)
  into v_pecas from generate_series(0,item.quantidade-1) s(indice);
  v_pecas := jsonb_set(v_pecas,array[p_indice::text,'conferido'],to_jsonb(p_conferido));
  update public.item_pedido set pecas=v_pecas where id=p_item;
end;
$$;

create function private.atualizar_retida(p_id uuid, p_acao text, p_remessa uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare retida public.peca_retida; remessa public.pedido; origem public.pedido;
begin
  if auth.uid() is null or not private.usuario_autorizado() then raise exception 'Acesso não autorizado'; end if;
  -- Bloqueia pedidos antes das peças, na mesma ordem usada pela conclusão da lavagem.
  perform 1 from public.pedido where id in (select pedido_origem_id from public.peca_retida where id=p_id)
    or id=p_remessa or id in (select pedido_remessa_id from public.peca_retida where id=p_id) order by id for update;
  select * into retida from public.peca_retida where id=p_id for update;
  if retida.id is null then raise exception 'Peça não encontrada'; end if;
  if p_acao='pronta' then
    if retida.estado='pronta' then return; end if;
    if retida.estado <> 'manchada' then raise exception 'A peça precisa estar em tratamento'; end if;
    update public.peca_retida set estado='pronta',atualizado_em=now() where id=p_id;
  elsif p_acao='anexar' then
    if retida.estado='em_remessa' and retida.pedido_remessa_id=p_remessa then return; end if;
    if retida.estado <> 'pronta' then raise exception 'Marque a peça como pronta antes de anexar'; end if;
    select * into remessa from public.pedido where id=p_remessa;
    if remessa.id is null or remessa.id=retida.pedido_origem_id or remessa.cliente_id<>retida.cliente_id or remessa.status not in ('recebido','em_lavagem','pronto') or remessa.deletado_em is not null
    then raise exception 'Escolha outra remessa aberta do mesmo cliente'; end if;
    update public.peca_retida set estado='em_remessa',pedido_remessa_id=p_remessa,atualizado_em=now() where id=p_id;
    if remessa.status='pronto' then
      update public.pedido set expedicao_em=coalesce(expedicao_em,now()) where id=remessa.id;
    end if;
  elsif p_acao='desanexar' then
    if retida.estado <> 'em_remessa' then raise exception 'Esta peça não está anexada'; end if;
    update public.peca_retida set estado='pronta',pedido_remessa_id=null,atualizado_em=now() where id=p_id;
    if not exists (
      select 1 from public.item_pedido i cross join lateral generate_series(0,i.quantidade-1) s(indice)
      where i.pedido_id=retida.pedido_remessa_id and not exists (
        select 1 from public.peca_retida r where r.item_origem_id=i.id and r.indice_origem=s.indice and r.estado<>'cancelada'
      )
    ) and not exists(select 1 from public.peca_retida where pedido_remessa_id=retida.pedido_remessa_id and estado='em_remessa') then
      update public.pedido set expedicao_em=null where id=retida.pedido_remessa_id and status='pronto';
    end if;
  elsif p_acao='tratar' then
    if retida.estado <> 'pronta' then raise exception 'A peça precisa estar pronta para voltar ao tratamento'; end if;
    update public.peca_retida set estado='manchada',atualizado_em=now() where id=p_id;
  elsif p_acao='cancelar' then
    select * into origem from public.pedido where id=retida.pedido_origem_id;
    if retida.estado not in ('manchada','pronta') or origem.status<>'em_lavagem' or retida.item_origem_id is null
    then raise exception 'Só é possível devolver ao pedido original enquanto ele estiver em lavagem'; end if;
    update public.peca_retida set estado='cancelada',atualizado_em=now() where id=p_id;
    perform private.conferir_peca_lavagem(retida.item_origem_id,retida.indice_origem,false);
  else raise exception 'Ação inválida';
  end if;
end;
$$;

create function private.finalizar_lavagem(p_pedido uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare pedido public.pedido; total integer; pendentes integer; disponiveis integer; anexadas integer;
begin
  if auth.uid() is null or not private.usuario_autorizado() then raise exception 'Acesso não autorizado'; end if;
  select * into pedido from public.pedido where id=p_pedido for update;
  if pedido.id is null or pedido.deletado_em is not null or pedido.status<>'em_lavagem' then raise exception 'Pedido não está em lavagem'; end if;
  perform 1 from public.item_pedido where pedido_id=p_pedido for update;
  select count(*),count(*) filter(where r.id is null and not coalesce((i.pecas->s.indice->>'conferido')::boolean,false)),
    count(*) filter(where r.id is null)
  into total,pendentes,disponiveis
  from public.item_pedido i cross join lateral generate_series(0,i.quantidade-1) s(indice)
  left join public.peca_retida r on r.item_origem_id=i.id and r.indice_origem=s.indice and r.estado<>'cancelada'
  where i.pedido_id=p_pedido;
  if total=0 or pendentes>0 then raise exception 'Confira as peças ou registre as manchadas antes de concluir'; end if;
  select count(*) into anexadas from public.peca_retida where pedido_remessa_id=p_pedido and estado='em_remessa';
  update public.pedido set status='pronto',expedicao_em=case when disponiveis+anexadas>0 then now() else null end where id=p_pedido;
end;
$$;

create function private.baixar_retidas_remessa() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status='entregue' and old.status is distinct from new.status then
    update public.peca_retida set estado='entregue',entregue_em=coalesce(new.entregue_em,now()),atualizado_em=now()
    where pedido_remessa_id=new.id and estado='em_remessa';
  elsif new.status='cancelado' or new.deletado_em is not null then
    update public.peca_retida set estado='pronta',pedido_remessa_id=null,atualizado_em=now()
    where pedido_remessa_id=new.id and estado='em_remessa';
  end if;
  return new;
end;
$$;
revoke all on function private.baixar_retidas_remessa() from public,anon,authenticated;
create trigger baixar_retidas_remessa after update of status,deletado_em on public.pedido
for each row execute function private.baixar_retidas_remessa();

create function public.separar_manchada(p_item uuid,p_indice integer,p_numero text,p_local text,p_observacoes text)
returns uuid language sql security invoker set search_path='' as $$
  select private.separar_manchada(p_item,p_indice,p_numero,p_local,p_observacoes);
$$;
create function public.conferir_peca_lavagem(p_item uuid,p_indice integer,p_conferido boolean)
returns void language sql security invoker set search_path='' as $$
  select private.conferir_peca_lavagem(p_item,p_indice,p_conferido);
$$;
create function public.atualizar_retida(p_id uuid,p_acao text,p_remessa uuid default null)
returns void language sql security invoker set search_path='' as $$
  select private.atualizar_retida(p_id,p_acao,p_remessa);
$$;
create function public.finalizar_lavagem(p_pedido uuid)
returns void language sql security invoker set search_path='' as $$
  select private.finalizar_lavagem(p_pedido);
$$;
revoke all on function public.separar_manchada(uuid,integer,text,text,text), private.separar_manchada(uuid,integer,text,text,text),
  public.conferir_peca_lavagem(uuid,integer,boolean), private.conferir_peca_lavagem(uuid,integer,boolean),
  public.atualizar_retida(uuid,text,uuid), private.atualizar_retida(uuid,text,uuid),
  public.finalizar_lavagem(uuid), private.finalizar_lavagem(uuid) from public,anon;
grant execute on function public.separar_manchada(uuid,integer,text,text,text), private.separar_manchada(uuid,integer,text,text,text),
  public.conferir_peca_lavagem(uuid,integer,boolean), private.conferir_peca_lavagem(uuid,integer,boolean),
  public.atualizar_retida(uuid,text,uuid), private.atualizar_retida(uuid,text,uuid),
  public.finalizar_lavagem(uuid), private.finalizar_lavagem(uuid) to authenticated;
