import { supabase } from '../lib/supabase'
import { dbErrorMessage } from './errors'

export type PreviaUniao = {
  assinatura: string
  valor_sugerido: number
  valor_separado: number
  total_pago: number
  peso_kg: number
  quantidade: number
  status_resultante: string
  pecas: Array<{ tipo_peca_id: string; nome: string; quantidade: number }>
}

export async function prepararUniaoLavagens(ids: string[]) {
  const { data, error } = await supabase.rpc('preparar_uniao_lavagens', { p_ids: ids })
  return { data: data as PreviaUniao | null, error: error ? dbErrorMessage(error) : null }
}

export async function juntarLavagens(ids: string[], valor: number, assinatura: string) {
  const { data, error } = await supabase.rpc('juntar_lavagens', {
    p_ids: ids, p_valor: valor, p_assinatura: assinatura,
  })
  return { data: data as string | null, error: error ? dbErrorMessage(error) : null }
}
