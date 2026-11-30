import { useMemo, useState } from 'react'
import { atualizarRetida, descreverPecaRetida, fetchRemessasCliente, origemPeca, pecaPendente, type PecaRetida } from '../data/pecasRetidas'
import { normalizeSearch } from '../lib/format'
import { StatusBanner } from './StatusBanner'
import styles from './ManchadasSeparadas.module.css'

const ESTADOS = { manchada: 'Manchada · em tratamento', pronta: 'Pronta para voltar', em_remessa: 'Anexada a uma remessa', entregue: 'Entregue', cancelada: 'Devolvida ao pedido original' }

function dataBr(data: string) {
  return data.slice(0, 10).split('-').reverse().join('/')
}

export function ManchadasSeparadas({ pecas, clienteId, onChange }: {
  pecas: PecaRetida[]; clienteId: string; onChange: () => Promise<void>
}) {
  const [busca, setBusca] = useState('')
  const [filtro, setFiltro] = useState('pendentes')
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [erro, setErro] = useState('')
  const [msg, setMsg] = useState('')
  const [anexando, setAnexando] = useState<string | null>(null)
  const [remessas, setRemessas] = useState<Awaited<ReturnType<typeof fetchRemessasCliente>>>([])
  const [remessaId, setRemessaId] = useState('')
  const [editando, setEditando] = useState<{ id: string; numero: string; local: string; observacoes: string } | null>(null)

  const grupos = useMemo(() => {
    const termo = normalizeSearch(busca)
    const lista = pecas.filter(p => {
      if (clienteId && p.cliente_id !== clienteId) return false
      if (filtro === 'pendentes' ? !pecaPendente(p) : p.estado !== filtro) return false
      return !termo || normalizeSearch([p.numero, p.tipo_nome, origemPeca(p), p.local_guardado, p.observacoes].join(' ')).includes(termo)
    })
    const mapa = new Map<string, PecaRetida[]>()
    lista.forEach(p => mapa.set(p.tipo_nome, [...(mapa.get(p.tipo_nome) ?? []), p]))
    return [...mapa.entries()].sort(([a], [b]) => a.localeCompare(b, 'pt-BR')).map(([tipo, itens]) => [
      tipo, itens.sort((a, b) => a.numero.localeCompare(b.numero, 'pt-BR', { numeric: true }) || a.cliente_nome.localeCompare(b.cliente_nome, 'pt-BR')),
    ] as const)
  }, [pecas, busca, filtro, clienteId])

  async function agir(peca: PecaRetida, acao: Parameters<typeof atualizarRetida>[1]) {
    if (ocupado) return
    if (acao === 'cancelar' && !window.confirm('Devolver esta peça à conferência do pedido original? Isso só é possível enquanto ele estiver em lavagem.')) return
    setOcupado(peca.id)
    setErro('')
    setMsg('')
    try {
      await atualizarRetida(peca.id, acao, acao === 'anexar' ? remessaId : undefined)
      setAnexando(null)
      setMsg('Controle da peça atualizado.')
      await onChange()
    } catch (error) {
      setErro(error instanceof Error ? error.message : String(error))
    } finally { setOcupado(null) }
  }

  async function escolherRemessa(peca: PecaRetida) {
    setOcupado(peca.id)
    setErro('')
    try {
      const candidatas = await fetchRemessasCliente(peca.cliente_id)
      setRemessas(candidatas.filter(p => p.id !== peca.pedido_origem_id))
      setRemessaId('')
      setAnexando(peca.id)
    } catch (error) {
      setErro(error instanceof Error ? error.message : String(error))
    } finally { setOcupado(null) }
  }

  async function salvarDescricao() {
    if (!editando || ocupado) return
    setOcupado(editando.id)
    setErro('')
    setMsg('')
    try {
      await descreverPecaRetida(editando.id, editando.numero, editando.local, editando.observacoes)
      setEditando(null)
      await onChange()
      setMsg('Descrição da peça salva.')
    } catch (error) {
      setErro(error instanceof Error ? error.message : String(error))
    } finally { setOcupado(null) }
  }

  return <section className="grid" style={{ gap: 14, minWidth: 0 }}>
    <header>
      <h2 style={{ fontSize: 20 }}>Manchadas separadas por tipo</h2>
      <p className="hint">Acompanhe o que ficou na lavanderia. Depois do tratamento, anexe a peça pronta a outra remessa do mesmo cliente para devolução.</p>
    </header>
    <div className={styles.filters}>
      <label>Buscar número, cliente ou origem
        <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Número, condomínio, bloco ou apartamento" />
      </label>
      <label>Mostrar
        <select value={filtro} onChange={e => setFiltro(e.target.value)}>
          <option value="pendentes">Todas as peças ainda na lavanderia</option>
          {Object.entries(ESTADOS).map(([valor, texto]) => <option key={valor} value={valor}>{texto}</option>)}
        </select>
      </label>
    </div>
    {erro && <StatusBanner kind="error" message={erro} />}
    {msg && <StatusBanner kind="success" message={msg} />}
    {grupos.length === 0 && <p className="panel hint" style={{ padding: 18 }}>Nenhuma peça neste filtro.</p>}
    {grupos.map(([tipo, itens]) => <section className="panel" key={tipo}>
      <div className="panelHeader"><h3>{tipo} · {itens.length} peça(s)</h3></div>
      <div className={styles.cards}>
        {itens.map(peca => <article key={peca.id} className={styles.card}>
          <div className={styles.top}><strong>Nº {peca.numero}</strong><span>{ESTADOS[peca.estado]}</span></div>
          <p><strong>{origemPeca(peca)}</strong></p>
          <p>Remessa original de {dataBr(peca.data_origem)} · #{peca.pedido_origem_id.slice(0, 8)}</p>
          <p>Guardada em <strong>{peca.local_guardado}</strong></p>
          {peca.observacoes && <p>{peca.observacoes}</p>}
          {peca.pedido_remessa_id && <p>Remessa de devolução #{peca.pedido_remessa_id.slice(0, 8)}</p>}
          {peca.entregue_em && <p>Entregue em {new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(peca.entregue_em))}</p>}
          <div className={styles.actions}>
            {pecaPendente(peca) && <button className="btn" disabled={ocupado !== null} onClick={() => setEditando({ id: peca.id, numero: peca.numero, local: peca.local_guardado, observacoes: peca.observacoes || '' })}>Descrição individual</button>}
            {peca.estado === 'manchada' && <button className="btn btnPrimary" disabled={ocupado !== null} onClick={() => void agir(peca, 'pronta')}>Tratada e pronta</button>}
            {peca.estado === 'pronta' && <>
              <button className="btn btnPrimary" disabled={ocupado !== null} onClick={() => void escolherRemessa(peca)}>Anexar a uma remessa</button>
              <button className="btn" disabled={ocupado !== null} onClick={() => void agir(peca, 'tratar')}>Voltar ao tratamento</button>
            </>}
            {peca.estado === 'em_remessa' && <button className="btn" disabled={ocupado !== null} onClick={() => void agir(peca, 'desanexar')}>Retirar desta remessa</button>}
            {(peca.estado === 'manchada' || peca.estado === 'pronta') && peca.origem?.status === 'em_lavagem' && peca.item_origem_id && <button className="btn" disabled={ocupado !== null} onClick={() => void agir(peca, 'cancelar')}>Voltar ao pedido original</button>}
          </div>
          {editando?.id === peca.id && <div className={styles.attach}>
            <label>Numeração
              <input value={editando.numero} maxLength={100} disabled={ocupado !== null} onChange={e => setEditando({ ...editando, numero: e.target.value })} />
            </label>
            <label>Onde ficou guardada
              <input value={editando.local} disabled={ocupado !== null} onChange={e => setEditando({ ...editando, local: e.target.value })} />
            </label>
            <label>Descrição da mancha / observações
              <textarea value={editando.observacoes} disabled={ocupado !== null} onChange={e => setEditando({ ...editando, observacoes: e.target.value })} />
            </label>
            <button className="btn btnPrimary" disabled={ocupado !== null || !editando.numero.trim()} onClick={() => void salvarDescricao()}>Salvar descrição</button>
            <button className="btn" disabled={ocupado !== null} onClick={() => setEditando(null)}>Cancelar</button>
          </div>}
          {anexando === peca.id && <div className={styles.attach}>
            {remessas.length ? <>
              <label>Remessa do mesmo cliente
                <select value={remessaId} onChange={e => setRemessaId(e.target.value)} disabled={ocupado !== null}>
                  <option value="">Selecione a remessa</option>
                  {remessas.map(r => <option key={r.id} value={r.id}>{dataBr(r.data_pedido)} · {r.status} · #{r.id.slice(0, 8)}</option>)}
                </select>
              </label>
              <button className="btn btnPrimary" disabled={ocupado !== null || !remessaId} onClick={() => void agir(peca, 'anexar')}>Confirmar devolução nesta remessa</button>
            </> : <p>Cadastre uma nova remessa para este cliente. A peça pronta continuará guardada aqui.</p>}
            <button className="btn" disabled={ocupado !== null} onClick={() => setAnexando(null)}>Fechar</button>
          </div>}
        </article>)}
      </div>
    </section>)}
  </section>
}
