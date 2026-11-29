import { supabase } from '../lib/supabase'
import { dbErrorMessage } from './errors'

export type PecaRetida = {
  id: string
  pedido_origem_id: string
  item_origem_id: string | null
  indice_origem: number
  cliente_id: string
  tipo_peca_id: string
  numero: string
  tipo_nome: string
  cliente_nome: string
  condominio: string | null
  bloco: string | null
  apartamento: string | null
  data_origem: string
  local_guardado: string
  observacoes: string | null
  estado: 'manchada' | 'pronta' | 'em_remessa' | 'entregue' | 'cancelada'
  pedido_remessa_id: string | null
  criado_em: string
  entregue_em: string | null
  origem?: { status: string } | null
}

export function pecaPendente(peca: PecaRetida) {
  return peca.estado !== 'entregue' && peca.estado !== 'cancelada'
}

export function origemPeca(peca: PecaRetida) {
  return [peca.cliente_nome, peca.condominio, peca.bloco && `Bloco ${peca.bloco}`, peca.apartamento && `Apto ${peca.apartamento}`].filter(Boolean).join(' · ')
}

export async function fetchPecasRetidas(clienteId?: string) {
  const pecas: PecaRetida[] = []
  for (let inicio = 0; ; inicio += 1000) {
    let query = supabase.from('peca_retida').select('*,origem:pedido!pedido_origem_id(status)').order('criado_em', { ascending: false }).order('id').range(inicio, inicio + 999)
    if (clienteId) query = query.eq('cliente_id', clienteId)
    const { data, error } = await query
    if (error) throw new Error(dbErrorMessage(error))
    pecas.push(...(data ?? []) as PecaRetida[])
    if (!data || data.length < 1000) return pecas
  }
}

export async function separarManchada(itemId: string, indice: number, numero: string, local: string, observacoes: string) {
  const { error } = await supabase.rpc('separar_manchada', {
    p_item: itemId, p_indice: indice, p_numero: numero, p_local: local, p_observacoes: observacoes,
  })
  if (error) throw new Error(dbErrorMessage(error))
}

export async function atualizarRetida(id: string, acao: 'pronta' | 'anexar' | 'desanexar' | 'tratar' | 'cancelar', remessaId?: string) {
  const { error } = await supabase.rpc('atualizar_retida', { p_id: id, p_acao: acao, p_remessa: remessaId ?? null })
  if (error) throw new Error(dbErrorMessage(error))
}

export async function fetchRemessasCliente(clienteId: string) {
  const { data, error } = await supabase.from('pedido')
    .select('id,data_pedido,status').eq('cliente_id', clienteId)
    .is('deletado_em', null).in('status', ['recebido', 'em_lavagem', 'pronto'])
    .order('data_pedido', { ascending: false })
  if (error) throw new Error(dbErrorMessage(error))
  return (data ?? []) as { id: string; data_pedido: string; status: string }[]
}
