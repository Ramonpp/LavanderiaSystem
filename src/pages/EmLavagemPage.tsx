import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchPedidosEmLavagem, fetchItensPorPedidos } from '../data/pedidos'
import { useSearchParams } from 'react-router-dom'
import { fetchPecasRetidas, pecaPendente, type PecaRetida } from '../data/pecasRetidas'
import { ManchadasSeparadas } from '../components/ManchadasSeparadas'
import { fetchTiposPeca } from '../data/tiposPeca'
import type { PedidoCliente, ItemPedido, TipoPeca } from '../types/models'
import { StatusBanner } from '../components/StatusBanner'
import { normalizeSearch } from '../lib/format'
import { supabase } from '../lib/supabase'
import styles from './EmLavagemPage.module.css'
import { aplicarConferenciaPendente, mesclarConferencia } from '../domain/conferencia'

type Ordenacao = 'recentes' | 'antigos' | 'proximo' | 'entrega' | 'cliente'

const FUSO_BRASIL = 'America/Sao_Paulo'

function formatarDataBrasil(data: string) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: FUSO_BRASIL,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(new Date(`${data}T12:00:00-03:00`))
}

function formatarDataHoraBrasil(dataHora: string) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: FUSO_BRASIL,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(dataHora))
}

export function EmLavagemPage() {
  const [params, setParams] = useSearchParams()
  const abaManchadas = params.get('aba') === 'manchadas'
  const [retidas, setRetidas] = useState<PecaRetida[]>([])
  const [ocupado, setOcupado] = useState(false)
  const [pedidos, setPedidos] = useState<PedidoCliente[]>([])
  const [itensMap, setItensMap] = useState<Record<string, ItemPedido[]>>({})
  const [tipos, setTipos] = useState<TipoPeca[]>([])
  const [loading, setLoading] = useState(true)
  const [carregado, setCarregado] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busca, setBusca] = useState('')
  const [somenteNaoDobradas, setSomenteNaoDobradas] = useState(false)
  const [ordenacao, setOrdenacao] = useState<Ordenacao>('recentes')
  const [tiposSelecionados, setTiposSelecionados] = useState<Set<string>>(new Set())
  const gravacoesRef = useRef(new Map<string, boolean>())
  const conferenciasConfirmadasRef = useRef(new Map<string, ItemPedido>())
  const [pecasSalvando, setPecasSalvando] = useState<Set<string>>(new Set())
  const nomesTiposPorId = useMemo(() => new Map(tipos.map((tipo) => [tipo.id, tipo.nome])), [tipos])
  const separadasPorPosicao = useMemo(() => new Map(retidas.filter(r => r.estado !== 'cancelada' && r.item_origem_id)
    .map(r => [`${r.item_origem_id}:${r.indice_origem}`, r])), [retidas])

  // Carrega todos os dados necessários
  async function loadData() {
    setLoading(true)
    setErro(null)
    try {
      const [pedidosRes, tiposRes, pecasRetidas] = await Promise.all([
        fetchPedidosEmLavagem(),
        fetchTiposPeca(),
        fetchPecasRetidas(),
      ])

      if (pedidosRes.error) {
        setErro(pedidosRes.error)
        setLoading(false)
        return
      }
      if (tiposRes.error) {
        setErro(tiposRes.error)
        setLoading(false)
        return
      }

      const activePedidos = pedidosRes.data
      setPedidos(activePedidos)
      setTipos(tiposRes.data)
      setRetidas(pecasRetidas)

      if (activePedidos.length > 0) {
        const pedidoIds = activePedidos.map((p) => p.id)
        const itensRes = await fetchItensPorPedidos(pedidoIds)
        if (itensRes.error) {
          setErro(itensRes.error)
        } else {
          // Agrupa os itens por pedido_id
          const grouped: Record<string, ItemPedido[]> = {}
          activePedidos.forEach((p) => {
            grouped[p.id] = itensRes.data.filter((item) => item.pedido_id === p.id)
          })
          setItensMap(Object.fromEntries(Object.entries(grouped).map(([pedidoId, itens]) => [
            pedidoId, itens.map(item => mesclarConferencia(conferenciasConfirmadasRef.current, item, gravacoesRef.current)),
          ])))
        }
      } else {
        setItensMap({})
      }
    } catch (err: unknown) {
      setErro(`Erro ao carregar dados: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setLoading(false)
      setCarregado(true)
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadData() }, 0)

    const channel = supabase
      .channel('em_lavagem_changes')
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'item_pedido' },
        (payload) => {
          const newItem = payload.new as ItemPedido
          setItensMap((prev) => {
            const orderId = newItem.pedido_id
            if (!prev[orderId]) return prev
            const updatedItems = prev[orderId].map((it) =>
              it.id === newItem.id ? mesclarConferencia(conferenciasConfirmadasRef.current, newItem, gravacoesRef.current) : it
            )
            return { ...prev, [orderId]: updatedItems }
          })
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'pedido' },
        (payload) => {
          const newPedido = payload.new as Pick<PedidoCliente, 'id' | 'status'>
          if (newPedido.status === 'pronto') {
            setPedidos((prev) => prev.filter((p) => p.id !== newPedido.id))
            setItensMap((prev) => {
              const copy = { ...prev }
              delete copy[newPedido.id]
              return copy
            })
          }
        }
      )
      .subscribe()

    return () => {
      window.clearTimeout(timer)
      supabase.removeChannel(channel)
    }
  }, [])

  function alternarFiltroTipo(tipoId: string) {
    setTiposSelecionados((atuais) => {
      const proximos = new Set(atuais)
      if (proximos.has(tipoId)) proximos.delete(tipoId)
      else proximos.add(tipoId)
      return proximos
    })
  }

  // Formata o cabeçalho do cliente
  function formatarNomeCliente(c: PedidoCliente['cliente']) {
    if (!c) return '—'
    const parts = []
    if (c.apartamento?.trim()) parts.push(`Ap ${c.apartamento.trim()}`)
    if (c.bloco?.trim()) parts.push(`Bloco ${c.bloco.trim()}`)
    if (c.condominio?.trim()) parts.push(c.condominio.trim())
    return parts.length > 0 ? `${c.nome} (${parts.join(' - ')})` : c.nome
  }

  // Verifica se todas as peças de todos os itens de um pedido estão conferidas
  const statusConferenciaPedidos = useMemo(() => {
    const statusMap: Record<string, { total: number; conferidas: number; retidas: number; finalizado: boolean }> = {}

    pedidos.forEach((p) => {
      const orderItems = itensMap[p.id] || []
      let total = 0
      let conferidas = 0
      let separadas = 0

      orderItems.forEach((item) => {
        total += item.quantidade
        const pecasList = item.pecas || []
        for (let i = 0; i < item.quantidade; i++) {
          if (separadasPorPosicao.has(`${item.id}:${i}`)) {
            separadas++
          } else if (pecasList[i]?.conferido) {
            conferidas++
          }
        }
      });

      statusMap[p.id] = {
        total,
        conferidas,
        retidas: separadas,
        finalizado: total > 0 && total === conferidas + separadas,
      }
    })

    return statusMap
  }, [pedidos, itensMap, separadasPorPosicao])

  const pedidosFiltrados = useMemo(() => {
    let filtrados = pedidos

    const termo = normalizeSearch(busca)
    if (termo) {
      filtrados = filtrados.filter((p) => {
        const nomeCliente = normalizeSearch(formatarNomeCliente(p.cliente))
        if (nomeCliente.includes(termo)) return true

        const orderItems = itensMap[p.id] || []
        const matchPeca = orderItems.some((item) => {
          if (normalizeSearch(nomesTiposPorId.get(item.tipo_peca_id) || 'Peça desconhecida').includes(termo)) return true
          const pecasList = item.pecas || []
          return pecasList.some((peca) => normalizeSearch(peca.id_peca || '').includes(termo))
        })
        if (matchPeca) return true

        return false
      })
    }

    if (tiposSelecionados.size > 0) {
      filtrados = filtrados.filter((pedido) =>
        (itensMap[pedido.id] || []).some((item) => tiposSelecionados.has(item.tipo_peca_id)),
      )
    }

    if (ordenacao === 'proximo') {
      filtrados = [...filtrados].sort((a, b) => {
        const statA = statusConferenciaPedidos[a.id]
        const statB = statusConferenciaPedidos[b.id]
        const percA = statA && statA.total > 0 ? (statA.conferidas + statA.retidas) / statA.total : 0
        const percB = statB && statB.total > 0 ? (statB.conferidas + statB.retidas) / statB.total : 0
        return percB - percA
      })
    } else if (ordenacao === 'antigos') {
      filtrados = [...filtrados].sort((a, b) => {
        return new Date(a.criado_em).getTime() - new Date(b.criado_em).getTime()
      })
    } else if (ordenacao === 'recentes') {
      filtrados = [...filtrados].sort((a, b) => {
        return new Date(b.criado_em).getTime() - new Date(a.criado_em).getTime()
      })
    } else if (ordenacao === 'entrega') {
      filtrados = [...filtrados].sort((a, b) => {
        const dataA = a.data_prevista_entrega || '9999-12-31'
        const dataB = b.data_prevista_entrega || '9999-12-31'
        return dataA.localeCompare(dataB)
      })
    } else if (ordenacao === 'cliente') {
      filtrados = [...filtrados].sort((a, b) =>
        (a.cliente?.nome || '').localeCompare(b.cliente?.nome || '', 'pt-BR'),
      )
    }

    return filtrados
  }, [pedidos, busca, itensMap, ordenacao, statusConferenciaPedidos, tiposSelecionados, nomesTiposPorId])

  async function handleTogglePeca(pedidoId: string, itemId: string, pecaIndex: number) {
    const item = (itensMap[pedidoId] || []).find(it => it.id === itemId)
    const chave = `${itemId}:${pecaIndex}`
    if (!item || ocupado || loading || gravacoesRef.current.has(chave)) return
    const anterior = item.pecas?.[pecaIndex]?.conferido ?? false
    if (!conferenciasConfirmadasRef.current.has(itemId)) conferenciasConfirmadasRef.current.set(itemId, item)
    const conferido = !anterior
    gravacoesRef.current.set(chave, conferido)
    setPecasSalvando(atuais => new Set(atuais).add(chave))
    setErro(null)
    setItensMap(atuais => ({
      ...atuais,
      [pedidoId]: (atuais[pedidoId] || []).map(linha =>
        linha.id === itemId ? aplicarConferenciaPendente(linha, gravacoesRef.current) : linha),
    }))
    function receberItem(recebido: ItemPedido) {
      const atualizado = mesclarConferencia(conferenciasConfirmadasRef.current, recebido, gravacoesRef.current)
      setItensMap(atuais => ({
        ...atuais,
        [pedidoId]: (atuais[pedidoId] || []).map(linha =>
          linha.id === itemId ? atualizado : linha),
      }))
    }
    try {
      const { data, error } = await supabase.rpc('conferir_peca_rapida', {
        p_item: itemId, p_indice: pecaIndex, p_conferido: conferido,
      })
      if (error) throw new Error(error.message)
      gravacoesRef.current.delete(chave)
      receberItem(data as ItemPedido)
    } catch (error) {
      gravacoesRef.current.delete(chave)
      // Confere só esta linha para recuperar inclusive uma resposta perdida da rede.
      try {
        const { data, error: falhaConsulta } = await supabase.from('item_pedido').select('*').eq('id', itemId).single()
        if (falhaConsulta) throw falhaConsulta
        receberItem(data as ItemPedido)
      } catch {
        receberItem(conferenciasConfirmadasRef.current.get(itemId) ?? item)
      }
      setErro(`Não foi possível confirmar a gravação desta peça. ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setPecasSalvando(atuais => {
        const proximo = new Set(atuais)
        proximo.delete(chave)
        return proximo
      })
    }
  }

  async function handleFinalizarPedido(pedidoId: string) {
    if (ocupado || gravacoesRef.current.size > 0) return
    setOcupado(true)
    setErro(null)
    setMsg(null)
    try {
      const { error } = await supabase.rpc('finalizar_lavagem', { p_pedido: pedidoId })
      if (error) throw new Error(error.message)
      setMsg('Remessa concluída. As peças manchadas continuam no controle separado e as peças liberadas seguem para expedição.')
      await loadData()
    } catch (error) {
      setErro(error instanceof Error ? error.message : String(error))
    } finally { setOcupado(false) }
  }

  async function handleFinalizarComManchas(pedido: PedidoCliente) {
    if (ocupado || gravacoesRef.current.size > 0) return
    const pendentes = (itensMap[pedido.id] || []).flatMap(item =>
      Array.from({ length: item.quantidade }, (_, indice) => ({
        item_id: item.id, indice, tipo: nomesTiposPorId.get(item.tipo_peca_id) || 'Peça',
      })).filter(peca => !item.pecas?.[peca.indice]?.conferido && !separadasPorPosicao.has(`${item.id}:${peca.indice}`)),
    )
    if (!pendentes.length) return
    const resumo = new Map<string, number>()
    pendentes.forEach(peca => resumo.set(peca.tipo, (resumo.get(peca.tipo) || 0) + 1))
    if (!window.confirm(`Concluir a remessa de ${formatarNomeCliente(pedido.cliente)} com ${pendentes.length} peça(s) manchada(s)?\n\n${[...resumo].map(([tipo, quantidade]) => `${tipo}: ${quantidade}`).join('\n')}\n\nTodas as peças não dobradas desta remessa serão separadas, incluindo os tipos ocultos pelos filtros. As descrições individuais poderão ser preenchidas depois.`)) return
    setOcupado(true)
    setErro(null)
    setMsg(null)
    try {
      const { data, error } = await supabase.rpc('finalizar_lavagem_com_manchas', {
        p_pedido: pedido.id, p_pendentes: pendentes.map(({ item_id, indice }) => ({ item_id, indice })),
      })
      if (error) throw new Error(error.message)
      setMsg(`Remessa concluída. ${data} peça(s) separada(s) em “Manchadas separadas por tipo”. Você pode descrever cada uma lá.`)
      await loadData()
    } catch (error) {
      setErro(error instanceof Error ? error.message : String(error))
      // Uma conferência simultânea pode mudar a lista antes da conclusão.
      const mensagem = error instanceof Error ? error.message : String(error)
      await loadData()
      setErro(mensagem)
    } finally { setOcupado(false) }
  }

  if (loading && !carregado) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '50vh', gap: 12 }}>
        <div style={{
          width: '28px',
          height: '28px',
          border: '3px solid var(--border)',
          borderTopColor: 'var(--accent)',
          borderRadius: '50%',
          animation: 'spin 0.8s linear infinite'
        }} />
        <span style={{ color: 'var(--muted)', fontSize: 14 }}>Carregando peças em lavagem...</span>
        <style>{`@keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }`}</style>
      </div>
    )
  }

  return (
    <div className={`grid ${styles.page}`} style={{ gap: 14 }}>
      <header className={styles.header}>
        <div>
          <h1>Em lavagem</h1>
          <p>Toque na numeração para marcar a peça como dobrada.</p>
        </div>
        <button className="btn" type="button" disabled={loading || ocupado || pecasSalvando.size > 0} onClick={() => void loadData()} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M23 4v6h-6" />
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
          </svg>
          <span>Atualizar</span>
        </button>
      </header>

      {erro ? <StatusBanner kind="error" message={erro} /> : null}
      {msg ? <StatusBanner kind="success" message={msg} /> : null}

      <div className={styles.tabs} role="group" aria-label="Área de lavagem">
        <button className="btn" type="button" aria-pressed={!abaManchadas} onClick={() => setParams({})}>Em lavagem</button>
        <button className="btn" type="button" aria-pressed={abaManchadas} onClick={() => setParams({ aba: 'manchadas' })}>
          Manchadas ({retidas.filter(pecaPendente).length})
        </button>
        {abaManchadas && params.get('cliente') && <button className="btn" type="button" onClick={() => setParams({ aba: 'manchadas' })}>Mostrar todos os clientes</button>}
      </div>
      {abaManchadas ? <ManchadasSeparadas pecas={retidas} clienteId={params.get('cliente') ?? ''} onChange={loadData} /> : <>

      {(pedidos.length > 0 || busca || tiposSelecionados.size > 0) && (
        <section className={`panel ${styles.filters}`} aria-label="Filtros da lavagem">
          <div className={styles.filterFields}>
            <label htmlFor="busca-cliente">Buscar cliente ou peça
              <input id="busca-cliente" type="search" placeholder="Nome, número, bloco ou apartamento"
                value={busca} onChange={e => setBusca(e.target.value)} />
            </label>
            <label htmlFor="ordenacao">Ordenar por
              <select id="ordenacao" value={ordenacao} onChange={e => setOrdenacao(e.target.value as Ordenacao)}>
                <option value="recentes">Mais recentes</option>
                <option value="antigos">Mais antigos</option>
                <option value="entrega">Entrega mais próxima</option>
                <option value="proximo">Mais próximo de acabar</option>
                <option value="cliente">Cliente (A–Z)</option>
              </select>
            </label>
          </div>
          <div className={styles.statusFilter}>
            <span id="exibir-pecas">Exibir peças</span>
            <div className={styles.segmented} role="group" aria-labelledby="exibir-pecas">
              <button type="button" aria-pressed={!somenteNaoDobradas} onClick={() => setSomenteNaoDobradas(false)}>Todas as peças</button>
              <button type="button" aria-pressed={somenteNaoDobradas} onClick={() => setSomenteNaoDobradas(true)}>Só não dobradas</button>
            </div>
          </div>
          {tipos.length > 0 && <details className={styles.typeFilters}>
            <summary>Filtrar por tipo de peça{tiposSelecionados.size > 0 ? ` (${tiposSelecionados.size} selecionado(s))` : ''}</summary>
            <div className={styles.typeChips}>
              {tipos.map(tipo => {
                const selecionado = tiposSelecionados.has(tipo.id)
                return <button key={tipo.id} type="button" className="btn" aria-pressed={selecionado}
                  onClick={() => alternarFiltroTipo(tipo.id)}
                  style={{ borderColor: selecionado ? 'var(--accent)' : 'var(--border)',
                    background: selecionado ? 'var(--accent-bg)' : 'var(--panel)',
                    color: selecionado ? 'var(--accent)' : 'var(--text-h)' }}>
                  {tipo.nome}
                </button>
              })}
              {tiposSelecionados.size > 0 && <button className="btn" type="button" onClick={() => setTiposSelecionados(new Set())}>Limpar tipos</button>}
            </div>
          </details>}
          <p className={styles.counter}>
            {pedidosFiltrados.length} {pedidosFiltrados.length === 1 ? 'pedido em lavagem' : 'pedidos em lavagem'}
            {tiposSelecionados.size > 0 && ` · ${tipos.filter(t => tiposSelecionados.has(t.id)).map(t => t.nome).join(', ')}`}
          </p>
        </section>
      )}

      {pedidosFiltrados.length === 0 ? (
        <div className="panel" style={{ padding: '40px 20px', textAlign: 'center', background: 'var(--panel)', borderRadius: '16px' }}>
          <div style={{ fontSize: 48, marginBottom: 12 }}>🧺</div>
          <h3 style={{ fontSize: 18, color: 'var(--text-h)', marginBottom: 6 }}>Nenhum pedido em lavagem</h3>
          <p style={{ color: 'var(--muted)', fontSize: 14, margin: 0 }}>
            {busca || tiposSelecionados.size > 0 ? 'Nenhum pedido encontrado com os filtros selecionados.' : 'Todos os enxovais já foram conferidos ou não há novos pedidos cadastrados.'}
          </p>
        </div>
      ) : (
        <div className="grid" style={{ gap: 16 }}>
          {pedidosFiltrados.map((p) => {
            const conf = statusConferenciaPedidos[p.id] || { total: 0, conferidas: 0, retidas: 0, finalizado: false }
            const todosItens = itensMap[p.id] || []
            const listItens = tiposSelecionados.size > 0
              ? todosItens.filter((item) => tiposSelecionados.has(item.tipo_peca_id))
              : todosItens

            return (
              <article
                key={p.id}
                className="panel"
                style={{
                  border: conf.finalizado ? '2px solid var(--ok)' : '1px solid var(--border)',
                  boxShadow: conf.finalizado ? '0 4px 20px -2px rgba(16, 185, 129, 0.12)' : 'var(--shadow)',
                  transition: 'all 0.3s ease',
                  borderRadius: '16px'
                }}
              >
                {/* Header do Card */}
                <div
                  className={`panelHeader ${styles.orderHeader}`}
                  style={{
                    background: conf.finalizado ? 'color-mix(in srgb, var(--ok), transparent 95%)' : 'transparent',
                    borderBottom: '1px solid var(--border)',
                    flexWrap: 'wrap',
                    gap: 12
                  }}
                >
                  <div style={{ flex: '1 1 auto' }}>
                    <h2 style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-h)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span>{formatarNomeCliente(p.cliente)}</span>
                      {conf.finalizado && (
                        <span style={{
                          background: 'var(--ok)',
                          color: '#fff',
                          fontSize: 11,
                          padding: '2px 8px',
                          borderRadius: '12px',
                          fontWeight: 600,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4
                        }}>
                          ✓ Conferência concluída
                        </span>
                      )}
                    </h2>
                    <div style={{ display: 'flex', gap: 12, marginTop: 4, flexWrap: 'wrap' }}>
                      <span className="hint" style={{ fontSize: 12 }}>
                        Data: <strong>{formatarDataBrasil(p.data_pedido)}</strong>
                      </span>
                      <span className="hint" style={{ fontSize: 12 }}>
                        Hora BR: <strong>{formatarDataHoraBrasil(p.criado_em)}</strong>
                      </span>
                      <span className="hint" style={{ fontSize: 12 }}>
                        Peso: <strong>{Number(p.peso_kg).toLocaleString('pt-BR')} kg</strong>
                      </span>
                    </div>
                  </div>

                  <div className={styles.orderActions}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: conf.finalizado ? 'var(--ok)' : 'var(--muted)' }}>
                      Dobradas: {conf.conferidas} · Separadas: {conf.retidas} · Total: {conf.total}
                    </span>
                    {conf.finalizado && <button
                      className="btn"
                      type="button"
                      onClick={() => void handleFinalizarPedido(p.id)}
                      disabled={!conf.finalizado || ocupado || loading || pecasSalvando.size > 0}
                      style={{
                        background: conf.finalizado ? 'var(--ok)' : 'transparent',
                        color: conf.finalizado ? '#fff' : 'var(--muted)',
                        border: conf.finalizado ? 'none' : '1px solid var(--border)',
                        fontWeight: 600,
                        fontSize: 13,
                        padding: '8px 16px',
                        cursor: conf.finalizado ? 'pointer' : 'not-allowed',
                        boxShadow: conf.finalizado ? '0 2px 8px rgba(16, 185, 129, 0.25)' : 'none',
                        transition: 'all 0.2s ease'
                      }}
                    >
                      Concluir remessa
                    </button>}
                    {!conf.finalizado && conf.total > 0 && <button className="btn" type="button"
                      disabled={ocupado || loading || pecasSalvando.size > 0} onClick={() => void handleFinalizarComManchas(p)}
                      style={{ minHeight: 44, whiteSpace: 'normal', borderColor: 'var(--warning)', color: 'var(--warning)' }}>
                      Concluir remessa com manchas
                    </button>}
                  </div>
                </div>

                {/* Corpo do Card - Itens e Peças */}
                <div className={`panelBody ${styles.orderBody}`}>
                  {somenteNaoDobradas && listItens.length > 0 && !listItens.some(item =>
                    Array.from({ length: item.quantidade }, (_, indice) => indice).some(indice =>
                      !item.pecas?.[indice]?.conferido && !separadasPorPosicao.has(`${item.id}:${indice}`),
                    ),
                  ) && <p className="hint">Nenhuma peça não dobrada nos tipos selecionados. A conclusão considera a remessa inteira.</p>}
                  {retidas.some(r => r.cliente_id === p.cliente_id && r.pedido_origem_id !== p.id && pecaPendente(r)) && <div className={styles.previousPieces}>
                    Este cliente tem peças de remessas anteriores na lavanderia.
                    <button className="btn" type="button" onClick={() => setParams({ aba: 'manchadas', cliente: p.cliente_id })}>Consultar peças anteriores</button>
                  </div>}
                  {retidas.filter(r => r.pedido_remessa_id === p.id && r.estado === 'em_remessa').map(r => <div className="hint" key={r.id}>
                    Peça pronta de remessa anterior anexada: <strong>{r.tipo_nome} nº {r.numero}</strong> · origem de {formatarDataBrasil(r.data_origem)}
                  </div>)}
                  {listItens.length === 0 ? (
                    <div className="hint" style={{ padding: '10px 0' }}>Este pedido não possui detalhes de peças cadastrados.</div>
                  ) : (
                    listItens.map((item) => {
                      const pecasList = item.pecas || []
                      const indicesVisiveis = Array.from({ length: item.quantidade }, (_, indice) => indice)
                        .filter(indice => !somenteNaoDobradas || (!pecasList[indice]?.conferido && !separadasPorPosicao.has(`${item.id}:${indice}`)))
                      if (!indicesVisiveis.length) return null
                      return (
                        <div
                          key={item.id}
                          style={{
                            background: 'var(--bg)',
                            borderRadius: '12px',
                            padding: '12px 14px',
                            border: '1px solid var(--border)'
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 6 }}>
                            <span style={{ fontWeight: 600, color: 'var(--text-h)', fontSize: 14 }}>
                              {nomesTiposPorId.get(item.tipo_peca_id) || 'Peça desconhecida'}
                            </span>
                            <span className="hint" style={{ fontSize: 12, fontWeight: 500 }}>
                              {somenteNaoDobradas ? `Não dobradas: ${indicesVisiveis.length}` : `Qtd: ${item.quantidade}`}
                            </span>
                          </div>

                          {/* Grid de peças clicáveis */}
                          <div className={styles.pieceGrid}>
                            {indicesVisiveis.map(idx => {
                              const peca = pecasList[idx] || { id_peca: 'Sem ID', conferido: false }
                              const separada = separadasPorPosicao.get(`${item.id}:${idx}`)
                              if (separada) return <div key={idx} style={{ padding: 12, border: '1px solid var(--warning)', borderRadius: 10, fontSize: 12 }}>
                                <strong>Nº {separada.numero}</strong>
                                <p>Separada · {separada.estado === 'entregue' ? 'Devolvida em outra remessa' : 'No controle de manchadas'}</p>
                                <button className="btn" type="button" onClick={() => setParams({ aba: 'manchadas', cliente: p.cliente_id })}>Consultar</button>
                              </div>
                              return (
                                <div key={idx} style={{ display: 'grid', gap: 8, alignContent: 'start', minWidth: 0 }}>
                                <button
                                  className={styles.pieceButton}
                                  type="button"
                                  disabled={ocupado || loading || pecasSalvando.has(`${item.id}:${idx}`)}
                                  aria-busy={pecasSalvando.has(`${item.id}:${idx}`)}
                                  onClick={() => void handleTogglePeca(p.id, item.id, idx)}
                                  style={{
                                    display: 'inline-flex',
                                    flexDirection: 'column',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    padding: '8px 10px',
                                    borderRadius: '10px',
                                    border: peca.conferido ? '1px solid var(--ok)' : '1px solid var(--border)',
                                    background: peca.conferido ? 'color-mix(in srgb, var(--ok), transparent 90%)' : 'var(--panel)',
                                    color: peca.conferido ? 'var(--ok)' : 'var(--text-h)',
                                    fontSize: 13,
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                    transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
                                    outline: 'none',
                                    boxShadow: peca.conferido ? '0 2px 6px rgba(16, 185, 129, 0.08)' : 'none',
                                    textAlign: 'center'
                                  }}
                                  title={peca.conferido ? 'Clique para desmarcar' : 'Clique para marcar como conferido/dobrado'}
                                >
                                  <span style={{ wordBreak: 'break-word', whiteSpace: 'normal', width: '100%', fontSize: 12, lineHeight: 1.2 }}>
                                    {peca.id_peca || 'Sem ID'}
                                  </span>
                                  <span style={{ fontSize: 10, fontWeight: 500, color: peca.conferido ? 'var(--ok)' : 'var(--muted)', marginTop: 2 }}>
                                    {peca.conferido ? '✓ Dobrada' : 'Não dobrada'}{pecasSalvando.has(`${item.id}:${idx}`) ? ' · salvando' : ''}
                                  </span>
                                </button>
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      )
                    })
                  )}

                  {conf.finalizado && <p className={styles.ready}>
                    {conf.retidas ? `Conferência concluída. ${conf.retidas} peça(s) ficam no controle separado.` : 'Todas as peças estão dobradas. A remessa pode ser concluída.'}
                  </p>}
                </div>
              </article>
            )
          })}
        </div>
      )}
      </>}
    </div>
  )
}
