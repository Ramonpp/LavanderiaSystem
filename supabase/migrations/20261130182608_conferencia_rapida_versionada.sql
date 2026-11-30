alter table public.item_pedido add column versao_conferencia bigint not null default 0;

create function private.incrementar_versao_conferencia() returns trigger
language plpgsql set search_path='' as $$
begin
  new.versao_conferencia := old.versao_conferencia + 1;
  return new;
end;
$$;
revoke all on function private.incrementar_versao_conferencia() from public,anon,authenticated;
create trigger incrementar_versao_conferencia before update on public.item_pedido
for each row execute function private.incrementar_versao_conferencia();

create function private.conferir_peca_rapida(p_item uuid,p_indice integer,p_conferido boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare resultado jsonb;
begin
  perform private.conferir_peca_lavagem(p_item,p_indice,p_conferido);
  select to_jsonb(i) into resultado from public.item_pedido i where i.id=p_item;
  return resultado;
end;
$$;
create function public.conferir_peca_rapida(p_item uuid,p_indice integer,p_conferido boolean)
returns jsonb language sql security invoker set search_path='' as $$
  select private.conferir_peca_rapida(p_item,p_indice,p_conferido);
$$;
revoke all on function public.conferir_peca_rapida(uuid,integer,boolean),private.conferir_peca_rapida(uuid,integer,boolean) from public,anon;
grant execute on function public.conferir_peca_rapida(uuid,integer,boolean),private.conferir_peca_rapida(uuid,integer,boolean) to authenticated;
notify pgrst,'reload schema';
