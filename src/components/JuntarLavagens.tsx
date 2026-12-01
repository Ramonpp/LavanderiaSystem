import { useState } from 'react'
import type { PedidoCliente } from '../types/models'
import { formatBRL } from '../lib/format'
import { receitaPedido } from '../domain/finance'
import { juntarLavagens, prepararUniaoLavagens } from '../data/uniaoLavagens'
import type { PreviaUniao } from '../data/uniaoLavagens'
import { StatusBanner } from './StatusBanner'
import './JuntarLavagens.css'

const etapa = (status: string) => status.replaceAll('_', ' ')
const dataBR = (data: string) => data.split('-').reverse().join('/')

export function JuntarLavagens({ pedidos, onConcluido, onFechar }: {
  pedidos: PedidoCliente[]
  onConcluido: () => Promise<void>
  onFechar: () => void
}) {
  const [clienteId, setClienteId] = useState('')
  const [ids, setIds] = useState<string[]>([])
  const [previa, setPrevia] = useState<PreviaUniao | null>(null)
  const [valor, setValor] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [erro, setErro] = useState<string | null>(null)

  const abertos = pedidos.filter(p => p.status !== 'cancelado' && p.pagamento_status !== 'pago')
  const clientes = [...new Map(abertos.map(p => [p.cliente_id, p.cliente])).entries()]
    .filter(([id]) => abertos.filter(p => p.cliente_id === id).length >= 2)
    .sort((a, b) => (a[1]?.nome ?? '').localeCompare(b[1]?.nome ?? '', 'pt-BR'))
  const candidatos = abertos.filter(p => p.cliente_id === clienteId)
  const numero = valor.trim() ? Number(valor.replace(',', '.')) : NaN
  const valorValido = Number.isFinite(numero) && numero >= 0 && numero <= 1000000
    && Math.abs(numero * 100 - Math.round(numero * 100)) < 0.00001
  const total = valorValido ? Math.max(40, numero) : 0
  const excedePago = previa != null && previa.total_pago > total

  function alterarSelecao(id: string) {
    setIds(atuais => atuais.includes(id) ? atuais.filter(x => x !== id) : [...atuais, id])
    setPrevia(null)
    setErro(null)
  }

  async function conferir() {
    setOcupado(true)
    setErro(null)
    try {
      const res = await prepararUniaoLavagens(ids)
      if (res.error || !res.data) { setErro(res.error ?? 'Não foi possível conferir as lavagens.'); return }
      setPrevia(res.data)
      setValor(res.data.valor_sugerido.toFixed(2).replace('.', ','))
    } catch { setErro('Não foi possível conferir. Tente novamente.') }
    finally { setOcupado(false) }
  }

  async function confirmar() {
    if (!previa || !valorValido || excedePago || ocupado) return
    setOcupado(true)
    setErro(null)
    try {
      const res = await juntarLavagens(ids, numero, previa.assinatura)
      if (res.error) { setErro(res.error); setPrevia(null); return }
      await onConcluido()
    } catch { setErro('Não foi possível confirmar. Atualize a lista antes de tentar novamente.'); setPrevia(null) }
    finally { setOcupado(false) }
  }

  return <section className="uniao-lavagens" aria-label="Juntar lavagens do mesmo cliente">
    <div className="uniao-cabecalho">
      <h3>Juntar lavagens</h3>
      <button className="btn" type="button" onClick={onFechar} disabled={ocupado}>Fechar</button>
    </div>
    <p>Selecione as lavagens do mesmo cliente que deseja juntar, de qualquer data, etapa ou valor. O peso e as quantidades de cada tipo de peça serão somados e o mínimo de R$ 40 será cobrado uma vez.</p>
    <p className="hint">Lavagens já pagas não podem ser selecionadas. Se houver etapas diferentes, o pedido unido fica na etapa mais atrasada, mantendo a conferência das peças.</p>
    {erro && <StatusBanner kind="error" message={erro} />}
    <div className="field">
      <label htmlFor="uniao-cliente">Cliente, condomínio, bloco e apartamento</label>
      <select id="uniao-cliente" value={clienteId} disabled={ocupado} onChange={e => {
        setClienteId(e.target.value); setIds([]); setPrevia(null); setErro(null)
      }}>
        <option value="">Selecione o cliente</option>
        {clientes.map(([id, c]) => <option key={id} value={id}>
          {[c?.nome ?? 'Cliente', c?.condominio, c?.bloco && `Bloco ${c.bloco}`, c?.apartamento && `Ap. ${c.apartamento}`].filter(Boolean).join(' · ')}
        </option>)}
      </select>
      {clientes.length === 0 && <span className="hint">Não há clientes com duas lavagens em aberto na lista atual.</span>}
    </div>
    <div className="uniao-opcoes">
      {candidatos.map(p => {
        return <label key={p.id} className={`uniao-opcao${ids.includes(p.id) ? ' selecionada' : ''}`}>
          <input type="checkbox" checked={ids.includes(p.id)} disabled={ocupado || (!ids.includes(p.id) && ids.length >= 20)}
            onChange={() => alterarSelecao(p.id)} />
          <span><strong>{dataBR(p.data_pedido)} · {Number(p.peso_kg).toLocaleString('pt-BR')} kg</strong>
            <span>{etapa(p.status)} · Pedido {p.id.slice(0, 8)}</span>
          </span>
          <strong>{formatBRL(receitaPedido(p))}</strong>
        </label>
      })}
    </div>
    {ids.length > 0 && <p className="hint">{ids.length} selecionadas · Até 20 lavagens por união. A data do pedido será a mais antiga; as datas e fotos originais ficarão no histórico.</p>}
    {!previa && <button className="btn btnPrimary" type="button" disabled={ocupado || ids.length < 2} onClick={conferir}>
      {ocupado ? 'Conferindo…' : 'Conferir valores'}
    </button>}
    {previa && <div className="uniao-previa">
      <h4>Confira antes de juntar</h4>
      <p>{previa.quantidade} lavagens · {Number(previa.peso_kg).toLocaleString('pt-BR')} kg</p>
      <p className="hint">Etapa após juntar: {etapa(previa.status_resultante)}</p>
      <dl aria-label="Quantidades das peças juntas">
        {previa.pecas.map(p => <div key={p.tipo_peca_id}><dt>{p.nome}</dt><dd>{p.quantidade}</dd></div>)}
        <div><dt>Total de peças</dt><dd>{previa.pecas.reduce((soma, p) => soma + p.quantidade, 0)}</dd></div>
      </dl>
      <div className="field">
        <label htmlFor="uniao-valor">Valor combinado antes do mínimo (R$)</label>
        <input id="uniao-valor" inputMode="decimal" value={valor} disabled={ocupado} onChange={e => setValor(e.target.value)} />
        <span className="hint">Sugestão com os descontos e adicionais cadastrados. Revise o valor, principalmente se um preço fixo antigo já incluía o mínimo.</span>
      </div>
      <dl>
        <div><dt>Separadas</dt><dd>{formatBRL(previa.valor_separado)}</dd></div>
        <div><dt>Total das lavagens juntas</dt><dd>{valorValido ? formatBRL(total) : 'Informe um valor válido'}</dd></div>
        <div><dt>Já pago</dt><dd>{formatBRL(previa.total_pago)}</dd></div>
        <div><dt>Falta pagar</dt><dd>{valorValido ? formatBRL(Math.max(0, total - previa.total_pago)) : '—'}</dd></div>
      </dl>
      {excedePago && <StatusBanner kind="error" message="O valor já pago ultrapassa o novo total. Ajuste os pagamentos antes de juntar." />}
      <p className="hint">As peças, a conferência e os pagamentos ficarão em um único pedido. O total conferido já inclui todos os adicionais e descontos.</p>
      <button className="btn btnPrimary" type="button" disabled={ocupado || !valorValido || excedePago} onClick={confirmar}>
        {ocupado ? 'Juntando…' : 'Confirmar união das lavagens'}
      </button>
    </div>}
  </section>
}

export function HistoricoLavagens({ pedido }: { pedido: PedidoCliente }) {
  const originais = pedido.lavagens_agrupadas ?? []
  if (!originais.length) return null
  const fotoUrl = (foto: string) => foto.startsWith('http') ? foto : `https://drive.google.com/file/d/${foto}/view?usp=drivesdk`
  return <details className="uniao-historico">
    <summary>{originais.length} lavagens juntas · Ver histórico</summary>
    {originais.map(p => <div key={p.id}>
      <strong>{dataBR(p.data_pedido)}</strong> · {Number(p.peso_kg).toLocaleString('pt-BR')} kg
      {p.foto_drive_id && <a href={fotoUrl(p.foto_drive_id)} target="_blank" rel="noopener noreferrer">Foto da balança</a>}
      {p.foto_entrega_drive_id && <a href={fotoUrl(p.foto_entrega_drive_id)} target="_blank" rel="noopener noreferrer">Foto da entrega</a>}
      {p.observacoes && <p>{p.observacoes}</p>}
    </div>)}
  </details>
}
