create index if not exists pluggy_transacao_cliente_id_idx
  on public.pluggy_transacao (cliente_id)
  where cliente_id is not null;

create index if not exists pluggy_pagamento_alocacao_pedido_id_idx
  on public.pluggy_pagamento_alocacao (pedido_id);

create policy pluggy_configuracao_sem_acesso_cliente
  on public.pluggy_configuracao
  for all
  to anon, authenticated
  using (false)
  with check (false);

create policy pluggy_webhook_evento_sem_acesso_cliente
  on public.pluggy_webhook_evento
  for all
  to anon, authenticated
  using (false)
  with check (false);

create policy pluggy_transacao_sem_acesso_cliente
  on public.pluggy_transacao
  for all
  to anon, authenticated
  using (false)
  with check (false);

create policy pluggy_pagamento_alocacao_sem_acesso_cliente
  on public.pluggy_pagamento_alocacao
  for all
  to anon, authenticated
  using (false)
  with check (false);
