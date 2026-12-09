import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchHistoricoPagamentos, type PagamentoHistorico } from '../data/financeiro'
import { formatBRL, normalizeSearch } from '../lib/format'
import { StatusBanner } from '../components/StatusBanner'

function dataBR(valor: string) {
  return new Date(`${valor}T12:00:00`).toLocaleDateString('pt-BR')
}

function dataIsoBrasil(valor: string | Date) {
  const data = typeof valor === 'string' ? new Date(valor) : valor
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(data)
  const parte = (tipo: string) => partes.find((item) => item.type === tipo)?.value ?? ''
  return `${parte('year')}-${parte('month')}-${parte('day')}`
}

function dataHoraBrasil(valor: string) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'medium',
  }).format(new Date(valor))
}

export function HistoricoPagamentosPage() {
  const hojeBrasil = dataIsoBrasil(new Date())
  const [pagamentos, setPagamentos] = useState<PagamentoHistorico[]>([])
  const [busca, setBusca] = useState('')
  const [dataInicio, setDataInicio] = useState(`${hojeBrasil.slice(0, 8)}01`)
  const [dataFim, setDataFim] = useState(hojeBrasil)
  const [loading, setLoading] = useState(true)
  const [erro, setErro] = useState<string | null>(null)

  async function carregar() {
    setLoading(true)
    setErro(null)
    const { data, error } = await fetchHistoricoPagamentos()
    setPagamentos(data)
    setErro(error)
    setLoading(false)
  }

  useEffect(() => {
    const timer = window.setTimeout(() => { void carregar() }, 0)
    return () => window.clearTimeout(timer)
  }, [])

  const pagamentosFiltrados = useMemo(() => {
    const termo = normalizeSearch(busca.trim())
    return pagamentos.filter((pagamento) => {
      const dataLocal = dataIsoBrasil(pagamento.criado_em)
      if (dataInicio && dataLocal < dataInicio) return false
      if (dataFim && dataLocal > dataFim) return false
      const cliente = pagamento.pedido?.cliente
      if (!termo) return true
      return normalizeSearch([
        cliente?.nome, cliente?.condominio, cliente?.bloco, cliente?.apartamento,
        pagamento.forma, pagamento.observacoes,
      ].filter(Boolean).join(' ')).includes(termo)
    })
  }, [busca, dataFim, dataInicio, pagamentos])

  const total = pagamentosFiltrados.reduce((soma, pagamento) => soma + Number(pagamento.valor), 0)

  return <div className="grid" style={{ gap: 12 }}>
    <header className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
      <div>
        <h1 style={{ fontSize: 22 }}>LOG de pagamentos</h1>
        <div className="hint">Contas registradas como recebidas, com data e horário de Brasília.</div>
      </div>
      <div className="row">
        <Link className="btn" to="/cobrancas">Voltar para cobranças</Link>
        <button className="btn" type="button" disabled={loading} onClick={() => void carregar()}>{loading ? 'Atualizando…' : 'Atualizar'}</button>
      </div>
    </header>

    {erro ? <StatusBanner kind="error" message={erro} /> : null}

    <section className="panel">
      <div className="panelHeader" style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ fontSize: 17 }}>Pagamentos encontrados</h2>
          <div className="hint">{pagamentosFiltrados.length} registro(s) no período selecionado.</div>
        </div>
        <strong style={{ color: 'var(--ok)', fontSize: 18 }}>{formatBRL(total)}</strong>
      </div>
      <div className="panelBody grid" style={{ gap: 12 }}>
        <div className="row" style={{ alignItems: 'end' }}>
          <div className="field" style={{ minWidth: 220, flex: 1 }}>
            <label htmlFor="busca-pagamentos">Buscar pagamento</label>
            <input id="busca-pagamentos" type="search" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Nome, condomínio, bloco ou apartamento" />
          </div>
          <div className="field">
            <label htmlFor="pagamentos-inicio">De</label>
            <input id="pagamentos-inicio" type="date" value={dataInicio} onChange={(e) => setDataInicio(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="pagamentos-fim">Até</label>
            <input id="pagamentos-fim" type="date" value={dataFim} onChange={(e) => setDataFim(e.target.value)} />
          </div>
        </div>

        {loading ? <div className="hint">Carregando pagamentos…</div> : null}

        {!loading ? <div className="tableWrap desktop-only">
          <table>
            <thead><tr><th>Registrado em</th><th>Cliente</th><th>Local</th><th>Pedido</th><th>Forma</th><th style={{ textAlign: 'right' }}>Valor</th></tr></thead>
            <tbody>
              {pagamentosFiltrados.map((pagamento) => {
                const cliente = pagamento.pedido?.cliente
                const local = [cliente?.condominio, cliente?.bloco ? `Bloco ${cliente.bloco}` : null, cliente?.apartamento ? `Apto ${cliente.apartamento}` : null].filter(Boolean).join(' · ')
                return <tr key={pagamento.id}>
                  <td>{dataHoraBrasil(pagamento.criado_em)}</td>
                  <td><strong>{cliente?.nome ?? 'Cliente não encontrado'}</strong></td>
                  <td>{local || '—'}</td>
                  <td>{pagamento.pedido?.data_pedido ? dataBR(pagamento.pedido.data_pedido) : '—'}</td>
                  <td style={{ textTransform: 'capitalize' }}>{pagamento.forma}</td>
                  <td style={{ textAlign: 'right' }}><strong>{formatBRL(Number(pagamento.valor))}</strong></td>
                </tr>
              })}
            </tbody>
          </table>
        </div> : null}

        {!loading ? <div className="mobile-card-list mobile-only">
          {pagamentosFiltrados.map((pagamento) => {
            const cliente = pagamento.pedido?.cliente
            return <div className="mobile-card" key={pagamento.id}>
              <div className="mobile-card-header"><strong>{cliente?.nome ?? 'Cliente não encontrado'}</strong><strong>{formatBRL(Number(pagamento.valor))}</strong></div>
              <div>{[cliente?.bloco ? `Bloco ${cliente.bloco}` : null, cliente?.apartamento ? `Apto ${cliente.apartamento}` : null].filter(Boolean).join(' · ') || 'Local não cadastrado'}</div>
              <div className="hint">{dataHoraBrasil(pagamento.criado_em)} · {pagamento.forma}</div>
            </div>
          })}
        </div> : null}

        {!loading && pagamentosFiltrados.length === 0 ? <div className="hint">Nenhum pagamento encontrado nesses filtros.</div> : null}
      </div>
    </section>
  </div>
}
