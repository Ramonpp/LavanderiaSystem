import { useState } from 'react'
import { separarManchada } from '../data/pecasRetidas'

export function SepararManchada({ itemId, indice, numeroInicial, onSeparar, disabled }: {
  itemId: string; indice: number; numeroInicial: string; onSeparar: () => Promise<void>; disabled: boolean
}) {
  const [aberto, setAberto] = useState(false)
  const [numero, setNumero] = useState(numeroInicial === 'Sem ID' ? '' : numeroInicial)
  const [local, setLocal] = useState('Área de manchadas')
  const [obs, setObs] = useState('')
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState('')

  async function salvar() {
    setSalvando(true)
    setErro('')
    try {
      await separarManchada(itemId, indice, numero, local, obs)
      await onSeparar()
      setAberto(false)
    } catch (error) {
      setErro(error instanceof Error ? error.message : String(error))
    } finally { setSalvando(false) }
  }

  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <button className="btn" type="button" disabled={disabled || salvando} onClick={() => setAberto(!aberto)} style={{ minHeight: 44, fontSize: 12 }}>
        {aberto ? 'Fechar' : 'Separar manchada'}
      </button>
      {aberto && <div style={{ display: 'grid', gap: 8 }}>
        <label style={{ fontSize: 12 }}>Numeração
          <input aria-label="Numeração da peça manchada" value={numero} maxLength={100} onChange={e => setNumero(e.target.value)} disabled={salvando} style={{ width: '100%' }} />
        </label>
        <label style={{ fontSize: 12 }}>Onde ficou guardada
          <input value={local} onChange={e => setLocal(e.target.value)} disabled={salvando} style={{ width: '100%' }} />
        </label>
        <label style={{ fontSize: 12 }}>Mancha / observação
          <textarea value={obs} onChange={e => setObs(e.target.value)} disabled={salvando} style={{ width: '100%' }} />
        </label>
        {erro && <p role="alert" style={{ color: 'var(--danger)', fontSize: 12 }}>{erro}</p>}
        <button className="btn btnPrimary" type="button" disabled={salvando || !numero.trim()} onClick={() => void salvar()} style={{ minHeight: 44 }}>
          {salvando ? 'Salvando…' : 'Guardar separada'}
        </button>
      </div>}
    </div>
  )
}
