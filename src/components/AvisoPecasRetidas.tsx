import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchPecasRetidas, pecaPendente, type PecaRetida } from '../data/pecasRetidas'

export function AvisoPecasRetidas({ clienteId }: { clienteId: string }) {
  const [resultado, setResultado] = useState<{ clienteId: string; pecas: PecaRetida[]; erro: string }>({ clienteId: '', pecas: [], erro: '' })
  useEffect(() => {
    if (!clienteId) return
    let ativo = true
    void fetchPecasRetidas(clienteId).then(pecas => {
      if (ativo) setResultado({ clienteId, pecas: pecas.filter(pecaPendente), erro: '' })
    }).catch(error => {
      if (ativo) setResultado({ clienteId, pecas: [], erro: error instanceof Error ? error.message : String(error) })
    })
    return () => { ativo = false }
  }, [clienteId])
  if (resultado.clienteId !== clienteId) return null
  if (resultado.erro) return <p role="alert" style={{ color: 'var(--danger)' }}>Falha ao consultar peças retidas deste cliente. {resultado.erro}</p>
  if (!resultado.pecas.length) return null
  return <aside style={{ border: '1px solid var(--warning)', borderRadius: 10, padding: 14 }}>
    <strong>Este cliente tem {resultado.pecas.length} peça(s) retida(s) de outras remessas</strong>
    <p style={{ fontSize: 13 }}>{resultado.pecas.map(p => `${p.tipo_nome} nº ${p.numero}`).join(' · ')}</p>
    <Link to={`/pedidos/em-lavagem?aba=manchadas&cliente=${clienteId}`}>Consultar manchadas e peças prontas para voltar</Link>
  </aside>
}
