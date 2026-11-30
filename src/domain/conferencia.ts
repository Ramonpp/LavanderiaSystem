import type { ItemPedido } from '../types/models'

export function aplicarConferenciaPendente(item: ItemPedido, pendentes: ReadonlyMap<string, boolean>): ItemPedido {
  let mudou = false
  const pecas = Array.from({ length: item.quantidade }, (_, indice) => {
    const peca = item.pecas?.[indice] ?? { id_peca: 'Sem ID', conferido: false }
    const valor = pendentes.get(`${item.id}:${indice}`)
    if (valor === undefined || valor === peca.conferido) return peca
    mudou = true
    return { ...peca, conferido: valor }
  })
  return mudou ? { ...item, pecas } : item
}

export function mesclarConferencia(confirmadas: Map<string, ItemPedido>, recebida: ItemPedido, pendentes: ReadonlyMap<string, boolean>) {
  const atual = confirmadas.get(recebida.id)
  const base = atual && (atual.versao_conferencia ?? 0) > (recebida.versao_conferencia ?? 0) ? atual : recebida
  confirmadas.set(recebida.id, base)
  return aplicarConferenciaPendente(base, pendentes)
}
