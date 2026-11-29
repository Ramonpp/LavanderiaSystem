import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  fetchItensPorPedidos,
  fetchPedidos,
  insertPedidoComItens,
  replaceItensPedido,
  updatePedido,
} from '../data/pedidos'
import { fetchClientes } from '../data/clientes'
import { fetchTiposPeca } from '../data/tiposPeca'
import type { Cliente, ItemPedido, OrderStatus, PagamentoStatus, PedidoCliente, TipoPeca } from '../types/models'
import { StatusBanner } from '../components/StatusBanner'
import { compressImage } from '../utils/image'
import { formatBRL } from '../lib/format'
import { supabase } from '../lib/supabase'
import { PRECO_MINIMO_PEDIDO } from '../domain/finance'
import { AvisoPecasRetidas } from '../components/AvisoPecasRetidas'

type ItemLinha = {
  key: string
  tipo_peca_id: string
  quantidade: string
  preco_unitario?: number
  pecas?: Array<{ id_peca: string; conferido: boolean }>
}

type PricingMode = 'kg' | 'fixo'

type RascunhoPedido = {
  clienteId: string
  dataPedido: string
  dataPrev: string
  status: OrderStatus
  pagamentoStatus: PagamentoStatus
  pesoKg: string
  modoPreco: PricingMode
  precoKg: string
  precoFixo: string
  observacoes: string
  descontoValor: string
  descontoTipo: 'percentual' | 'fixo'
  itensLinhas: ItemLinha[]
  atualizadoEm: string
}

const RASCUNHO_PEDIDO_KEY = 'lavanderia:novo-pedido:rascunho:v1'
const RASCUNHO_FOTO_DB = 'lavanderia-rascunhos'
const RASCUNHO_FOTO_STORE = 'arquivos'
const RASCUNHO_FOTO_KEY = 'novo-pedido-foto'

function carregarRascunho(): RascunhoPedido | null {
  try {
    const salvo = localStorage.getItem(RASCUNHO_PEDIDO_KEY)
    return salvo ? JSON.parse(salvo) as RascunhoPedido : null
  } catch {
    return null
  }
}

function abrirBancoRascunhos(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(RASCUNHO_FOTO_DB, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(RASCUNHO_FOTO_STORE)) {
        request.result.createObjectStore(RASCUNHO_FOTO_STORE)
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function salvarFotoRascunho(file: File | null) {
  if (!('indexedDB' in window)) return
  const db = await abrirBancoRascunhos()
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(RASCUNHO_FOTO_STORE, 'readwrite')
    const store = transaction.objectStore(RASCUNHO_FOTO_STORE)
    if (file) store.put(file, RASCUNHO_FOTO_KEY)
    else store.delete(RASCUNHO_FOTO_KEY)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
  })
  db.close()
}

async function carregarFotoRascunho(): Promise<File | null> {
  if (!('indexedDB' in window)) return null
  const db = await abrirBancoRascunhos()
  const file = await new Promise<File | null>((resolve, reject) => {
    const request = db.transaction(RASCUNHO_FOTO_STORE, 'readonly')
      .objectStore(RASCUNHO_FOTO_STORE)
      .get(RASCUNHO_FOTO_KEY)
    request.onsuccess = () => resolve(request.result instanceof File ? request.result : null)
    request.onerror = () => reject(request.error)
  })
  db.close()
  return file
}

function newKey() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `${Date.now()}_${Math.random().toString(16).slice(2)}`
}

const PEDIDO_MINIMO: Array<{ nome: string; quantidade: string }> = [
  { nome: 'Toalha de piso', quantidade: '1' },
  { nome: 'Toalha de banho', quantidade: '2' },
  { nome: 'Toalha de rosto', quantidade: '1' },
  { nome: 'Lencol', quantidade: '2' },
  { nome: 'Fronha', quantidade: '2' },
  { nome: 'Pano de prato', quantidade: '1' },
]

function resolverTipoId(tipos: import('../types/models').TipoPeca[], nome: string): string {
  const n = nome.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '')
  return tipos.find((t) =>
    t.nome.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '') === n,
  )?.id ?? ''
}

function gerarLinhasPadrao(tipos: import('../types/models').TipoPeca[]): ItemLinha[] {
  const linhas = PEDIDO_MINIMO
    .map(({ nome, quantidade }) => {
      const tipo_peca_id = resolverTipoId(tipos, nome)
      return {
        key: newKey(),
        tipo_peca_id,
        quantidade,
        preco_unitario: Number(tipos.find((t) => t.id === tipo_peca_id)?.preco_unitario ?? 0),
      }
    })
    .filter((l) => l.tipo_peca_id !== '')
  return linhas.length > 0 ? linhas : [{ key: newKey(), tipo_peca_id: tipos[0]?.id ?? '', quantidade: '1', preco_unitario: Number(tipos[0]?.preco_unitario ?? 0) }]
}

const statusOpções: OrderStatus[] = ['recebido', 'em_lavagem', 'pronto', 'entregue', 'cancelado']
const pagamentoOpcoes: { value: PagamentoStatus; label: string }[] = [
  { value: 'pago', label: 'Pago' },
  { value: 'devendo', label: 'Devendo' },
  { value: 'em_andamento', label: 'Em Andamento' },
]

export function CriarPedidoPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const [rascunhoInicial] = useState(() => new URLSearchParams(location.search).has('edit') ? null : carregarRascunho())
  const ignorarProximoSalvamentoRef = useRef(false)
  const primeiraAtualizacaoDataRef = useRef(true)
  const [clientes, setClientes] = useState<Cliente[]>([])
  const [tipos, setTipos] = useState<TipoPeca[]>([])
  const [erro, setErro] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  const [editandoId, setEditandoId] = useState<string | null>(null)

  const [clienteId, setClienteId] = useState(rascunhoInicial?.clienteId ?? '')
  const [dataPedido, setDataPedido] = useState(() => rascunhoInicial?.dataPedido ?? new Date().toISOString().slice(0, 10))
  const [dataPrev, setDataPrev] = useState(rascunhoInicial?.dataPrev ?? '')
  const [status, setStatus] = useState<OrderStatus>(rascunhoInicial?.status ?? 'em_lavagem')
  const [pagamentoStatus, setPagamentoStatus] = useState<PagamentoStatus>(rascunhoInicial?.pagamentoStatus ?? 'devendo')
  const [pesoKg, setPesoKg] = useState(rascunhoInicial?.pesoKg ?? '')

  const [modoPreco, setModoPreco] = useState<PricingMode>(rascunhoInicial?.modoPreco ?? 'kg')
  const [precoKg, setPrecoKg] = useState(rascunhoInicial?.precoKg ?? '15')
  const [precoFixo, setPrecoFixo] = useState(rascunhoInicial?.precoFixo ?? '')

  const [observacoes, setObservacoes] = useState(rascunhoInicial?.observacoes ?? '')
  const [descontoValor, setDescontoValor] = useState(rascunhoInicial?.descontoValor ?? '0')
  const [descontoTipo, setDescontoTipo] = useState<'percentual' | 'fixo'>(rascunhoInicial?.descontoTipo ?? 'fixo')

  const [itensLinhas, setItensLinhas] = useState<ItemLinha[]>(rascunhoInicial?.itensLinhas ?? [])

  const [fotoFile, setFotoFile] = useState<File | null>(null)
  const [fotoPreview, setFotoPreview] = useState<string | null>(null)
  const [enviandoFoto, setEnviandoFoto] = useState(false)
  const [fotoDriveIdExistente, setFotoDriveIdExistente] = useState<string | null>(null)
  const [prevClienteId, setPrevClienteId] = useState('')

  useEffect(() => {
    if (new URLSearchParams(location.search).has('edit')) return
    if (!rascunhoInicial) return
    let ativo = true
    void carregarFotoRascunho().then((file) => {
      if (!ativo || !file) return
      setFotoFile(file)
      setFotoPreview(URL.createObjectURL(file))
    }).catch(() => undefined)
    return () => { ativo = false }
  }, [location.search, rascunhoInicial])

  useEffect(() => {
    if (editandoId || new URLSearchParams(location.search).has('edit')) return
    if (ignorarProximoSalvamentoRef.current) {
      ignorarProximoSalvamentoRef.current = false
      return
    }
    const rascunho: RascunhoPedido = {
      clienteId, dataPedido, dataPrev, status, pagamentoStatus, pesoKg,
      modoPreco, precoKg, precoFixo, observacoes, descontoValor, descontoTipo,
      itensLinhas,
      atualizadoEm: new Date().toISOString(),
    }
    try {
      localStorage.setItem(RASCUNHO_PEDIDO_KEY, JSON.stringify(rascunho))
    } catch {
      // O preenchimento continua funcionando mesmo se o armazenamento estiver indisponível.
    }
  }, [clienteId, dataPedido, dataPrev, status, pagamentoStatus, pesoKg, modoPreco, precoKg, precoFixo, observacoes, descontoValor, descontoTipo, itensLinhas, editandoId, location.search])

  useEffect(() => {
    if (!clienteId || clientes.length === 0) return
    const oldCliente = clientes.find((c) => c.id === prevClienteId)
    const newCliente = clientes.find((c) => c.id === clienteId)

    const oldDefault = oldCliente ? [oldCliente.apartamento?.trim(), oldCliente.bloco?.trim()].filter(Boolean).join(' / ') : ''
    const newDefault = newCliente ? [newCliente.apartamento?.trim(), newCliente.bloco?.trim()].filter(Boolean).join(' / ') : ''

    setItensLinhas((xs) =>
      xs.map((l) => {
        const q = Math.round(Number(l.quantidade)) || 0
        if (q <= 0) return l
        const currentPecas = l.pecas || []
        const updatedPecas = Array.from({ length: q }, (_, i) => {
          const existing = currentPecas[i]
          const currentVal = existing?.id_peca ?? ''
          let valToSet = currentVal
          if (prevClienteId === '') {
            if (!currentVal) {
              valToSet = newDefault
            }
          } else {
            if (!currentVal || currentVal === oldDefault) {
              valToSet = newDefault
            }
          }
          return {
            id_peca: valToSet,
            conferido: existing?.conferido ?? false,
          }
        })
        return { ...l, pecas: updatedPecas }
      })
    )
    setPrevClienteId(clienteId)
  }, [clienteId, clientes])

  function formatarNomeCliente(c: { nome: string; condominio?: string | null; bloco?: string | null; apartamento?: string | null } | null) {
    if (!c) return '—'
    const parts = []
    if (c.apartamento?.trim()) parts.push(c.apartamento.trim())
    if (c.bloco?.trim()) parts.push(c.bloco.trim())
    return parts.length > 0 ? `${c.nome} (${parts.join(' ')})` : c.nome
  }

  const primeiraPecaDisponível = useMemo(() => tipos[0]?.id ?? '', [tipos])

  const totalServico = useMemo(() => {
    const peso = Number(String(pesoKg).replace(',', '.')) || 0
    if (modoPreco === 'kg') {
      const pk = Number(String(precoKg).replace(',', '.')) || 0
      return peso * pk
    } else {
      return Number(String(precoFixo).replace(',', '.')) || 0
    }
  }, [modoPreco, pesoKg, precoKg, precoFixo])

  const adicionalPecas = useMemo(() => itensLinhas.reduce((total, linha) => {
    const quantidade = Math.max(0, Math.round(Number(String(linha.quantidade).replace(',', '.'))) || 0)
    return total + quantidade * Number(linha.preco_unitario ?? 0)
  }, 0), [itensLinhas])

  const totalBruto = totalServico + adicionalPecas

  const totalComDesconto = useMemo(() => {
    const dVal = Number(String(descontoValor).replace(',', '.')) || 0
    if (dVal <= 0) return totalBruto
    if (descontoTipo === 'percentual') {
      return totalBruto * (1 - dVal / 100)
    } else {
      return Math.max(0, totalBruto - dVal)
    }
  }, [totalBruto, descontoValor, descontoTipo])
  const totalAPagar = Math.max(PRECO_MINIMO_PEDIDO, totalComDesconto)
  async function reloadAll() {
    setErro(null)
    const [peds, cls, tp] = await Promise.all([
      fetchPedidos(),
      fetchClientes(true),
      fetchTiposPeca(),
    ])

    setClientes(cls.data)
    setTipos(tp.data)

    const e = peds.error ?? cls.error ?? tp.error ?? null
    if (e) setErro(e)

    const searchParams = new URLSearchParams(location.search)
    const editIdParam = searchParams.get('edit')
    if (editIdParam) {
      const pToEdit = peds.data.find(x => x.id === editIdParam)
      if (pToEdit) {
        preencherEdição(pToEdit)
        return
      }
    }

    setClienteId((cur) => {
      if (cur) return cur
      const primeiro = cls.data.find((c) => c.ativo)?.id ?? cls.data[0]?.id
      return primeiro ?? ''
    })

    setItensLinhas((cur) => (cur.length > 0 ? cur : gerarLinhasPadrao(tp.data)))
  }

  useEffect(() => {
    void reloadAll()
  }, [])

  function limparForm() {
    ignorarProximoSalvamentoRef.current = true
    if (!editandoId) {
      try {
        localStorage.removeItem(RASCUNHO_PEDIDO_KEY)
      } catch {
        // O formulário ainda pode ser limpo se o armazenamento estiver indisponível.
      }
      void salvarFotoRascunho(null).catch(() => undefined)
    }
    setEditandoId(null)
    const d = new Date().toISOString().slice(0, 10)
    setDataPedido(d)
    setDataPrev(addDaysIso(d, 2))
    setStatus('em_lavagem')
    setPagamentoStatus('devendo')
    setPesoKg('')
    setModoPreco('kg')
    setPrecoKg('15')
    setPrecoFixo('')
    setObservacoes('')
    setDescontoValor('0')
    setDescontoTipo('fixo')
    setItensLinhas(gerarLinhasPadrao(tipos))
    setMsg(null)
    setFotoFile(null)
    if (fotoPreview) URL.revokeObjectURL(fotoPreview)
    setFotoPreview(null)
    setFotoDriveIdExistente(null)
  }

  function adicionarLinhaItem() {
    const key = newKey()
    const selected = clientes.find((c) => c.id === clienteId)
    const defaultId = selected ? [selected.apartamento?.trim(), selected.bloco?.trim()].filter(Boolean).join(' / ') : ''
    setItensLinhas((xs) => [
      ...xs,
      { key, tipo_peca_id: primeiraPecaDisponível, quantidade: '1', preco_unitario: Number(tipos.find((t) => t.id === primeiraPecaDisponível)?.preco_unitario ?? 0), pecas: [{ id_peca: defaultId, conferido: false }] },
    ])
    setTimeout(() => {
      const el = document.getElementById(`item-row-${key}`)
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        const select = el.querySelector('select')
        if (select) select.focus()
      }
    }, 100)
  }

  function handleQuantidadeChange(key: string, value: string) {
    const isBlank = value.trim() === ''
    const q = Math.max(0, Math.round(Number(value.replace(',', '.'))) || 0)

    const selected = clientes.find((c) => c.id === clienteId)
    const defaultId = selected ? [selected.apartamento?.trim(), selected.bloco?.trim()].filter(Boolean).join(' / ') : ''

    setItensLinhas((xs) =>
      xs.map((l) => {
        if (l.key !== key) return l
        const currentPecas = l.pecas || []

        // Se o campo de quantidade for limpo temporariamente enquanto o usuário digita, mantém as peças atuais
        if (isBlank || q === 0) {
          return { ...l, quantidade: value }
        }

        const fallbackId = currentPecas.find((p) => p.id_peca?.trim())?.id_peca || defaultId

        const updatedPecas = Array.from({ length: q }, (_, i) => {
          // Preserva ID existente se houver; se for novo slot, herda o ID existente ou default
          return currentPecas[i] || { id_peca: fallbackId, conferido: false }
        })
        return { ...l, quantidade: value, pecas: updatedPecas }
      })
    )
  }

  function removerLinhaItem(key: string) {
    setItensLinhas((xs) => (xs.length <= 1 ? xs : xs.filter((x) => x.key !== key)))
  }

  async function preencherEdição(p: PedidoCliente) {
    setErro(null)
    setMsg(null)
    setEditandoId(p.id)
    setClienteId(p.cliente_id)
    setDataPedido(p.data_pedido)
    setDataPrev(p.data_prevista_entrega ?? '')
    setStatus(p.status)
    setPagamentoStatus(p.pagamento_status ?? 'devendo')
    setPesoKg(String(p.peso_kg ?? ''))
    setFotoDriveIdExistente(p.foto_drive_id ?? null)
    setFotoFile(null)
    setFotoPreview(null)

    const temFixo = p.preco_fixo != null
    const temKg = p.preco_por_kg != null
    if (temFixo && !temKg) setModoPreco('fixo')
    else setModoPreco('kg')
    setPrecoKg(p.preco_por_kg == null ? '' : String(p.preco_por_kg))
    setPrecoFixo(p.preco_fixo == null ? '' : String(p.preco_fixo))
    setObservacoes(p.observacoes ?? '')
    setDescontoValor(p.desconto_valor == null ? '0' : String(p.desconto_valor))
    setDescontoTipo(p.desconto_tipo || 'fixo')

    const { data } = await fetchItensPorPedidos([p.id])
    const linhas: ItemLinha[] =
      data.length > 0
        ? data.map((it) => ({
          key: it.id ?? newKey(),
          tipo_peca_id: it.tipo_peca_id,
          quantidade: String(it.quantidade),
          preco_unitario: Number(it.preco_unitario ?? 0),
          pecas: it.pecas || [],
        }))
        : [{ key: newKey(), tipo_peca_id: primeiraPecaDisponível, quantidade: '1', preco_unitario: Number(tipos.find((t) => t.id === primeiraPecaDisponível)?.preco_unitario ?? 0), pecas: [] }]
    setItensLinhas(linhas)
  }

  function montarItensPersistência(): Omit<ItemPedido, 'id' | 'pedido_id' | 'criado_em'>[] {
    const resultado: Omit<ItemPedido, 'id' | 'pedido_id' | 'criado_em'>[] = []

    for (const l of itensLinhas) {
      if (!l.tipo_peca_id) continue

      const q = Math.round(Number(String(l.quantidade).replace(',', '.')))
      if (!Number.isFinite(q) || q <= 0) {
        continue
      }

      resultado.push({
        tipo_peca_id: l.tipo_peca_id,
        quantidade: q,
        peso_linha_kg: null,
        preco_unitario: Number(l.preco_unitario ?? 0),
        pecas: l.pecas || [],
      })
    }

    return resultado
  }

  function addDaysIso(iso: string, days: number) {
    const d = new Date(`${iso}T00:00:00`)
    d.setDate(d.getDate() + days)
    return d.toISOString().slice(0, 10)
  }

  useEffect(() => {
    if (editandoId) return
    if (primeiraAtualizacaoDataRef.current) {
      primeiraAtualizacaoDataRef.current = false
      if (rascunhoInicial) return
    }
    if (dataPedido) setDataPrev(addDaysIso(dataPedido, 2))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataPedido, editandoId, rascunhoInicial])
  async function salvarPedido() {
    setErro(null)
    setMsg(null)

    if (!clienteId) {
      setErro('Selecione um cliente.')
      return
    }
    const peso = Number(String(pesoKg).replace(',', '.'))
    if (!Number.isFinite(peso) || peso < 0) {
      setErro('Peso (kg) inválido.')
      return
    }

    const pk = Number(String(precoKg).replace(',', '.'))
    const pf = Number(String(precoFixo).replace(',', '.'))
    const descVal = Number(String(descontoValor).replace(',', '.'))

    let preco_por_kg: number | null
    let preco_fixo: number | null

    if (modoPreco === 'kg') {
      if (!Number.isFinite(pk) || pk < 0) {
        setErro('Preço por kg inválido.')
        return
      }
      preco_por_kg = pk
      preco_fixo = null
    } else {
      if (!Number.isFinite(pf) || pf < 0) {
        setErro('Preço fixo inválido.')
        return
      }
      preco_fixo = pf
      preco_por_kg = null
    }

    if (!Number.isFinite(descVal) || descVal < 0) {
      setErro('Desconto inválido.')
      return
    }

    const itensLimpos = montarItensPersistência()
    if (itensLimpos.length === 0) {
      setErro('Informe ao menos uma linha de item com tipo e quantidade válida.')
      return
    }

    let uploadedFileId: string | null = null
    if (fotoFile) {
      setEnviandoFoto(true)
      try {
        const compressedBlob = await compressImage(fotoFile)
        const clientObj = clientes.find((c) => c.id === clienteId)
        const clientName = clientObj ? clientObj.nome : 'Cliente Desconhecido'

        // Criar FormData para enviar para a Edge Function upload-to-drive
        const formData = new FormData()
        formData.append('clientName', clientName)
        formData.append('date', dataPedido)
        formData.append('apartamento', clientObj?.apartamento || '')
        formData.append('peso', String(peso))
        formData.append('file', compressedBlob, `pesagem_${Date.now()}.jpg`)

        const { data: resData, error: invokeError } = await supabase.functions.invoke('upload-to-drive', {
          body: formData,
        })

        if (invokeError) {
          let msg = invokeError.message
          try {
            if ((invokeError as any).context) {
              const errJson = await (invokeError as any).context.json()
              if (errJson?.error) msg = errJson.error
            }
          } catch {
            // fallback para msg original
          }
          throw new Error(msg)
        }

        if (resData?.destination === 'supabase_storage' && resData.publicUrl) {
          uploadedFileId = resData.publicUrl
        } else if (resData?.fileId) {
          uploadedFileId = resData.fileId
        } else {
          throw new Error('O serviço de upload não retornou a identificação da foto.')
        }
      } catch (err: any) {
        setErro(`Erro no upload da foto: ${err.message}`)
        setEnviandoFoto(false)
        return
      }
      setEnviandoFoto(false)
    }

    const pedidoBase = {
      cliente_id: clienteId,
      data_pedido: dataPedido,
      data_prevista_entrega: dataPrev.trim().length === 0 ? null : dataPrev,
      status,
      pagamento_status: pagamentoStatus,
      peso_kg: peso,
      preco_por_kg,
      preco_fixo,
      adicional_pecas: adicionalPecas,
      desconto_valor: descVal,
      desconto_tipo: descontoTipo,
      observacoes: observacoes.trim().length === 0 ? null : observacoes.trim(),
      foto_drive_id: uploadedFileId || fotoDriveIdExistente,
    }

    if (editandoId) {
      const { error: u } = await updatePedido(editandoId, pedidoBase)
      if (u) {
        if (u.includes('foto_drive_id')) {
          setErro('Erro no banco: a coluna "foto_drive_id" não existe. Por favor, execute o script SQL de migração no painel do Supabase.')
        } else {
          setErro(u)
        }
        return
      }
      const { error: r } = await replaceItensPedido(editandoId, itensLimpos)
      if (r) {
        setErro(r)
        return
      }
      setMsg('Pedido atualizado.')
      limparForm()
      navigate('/pedidos/lista', { state: { msg: 'Pedido atualizado com sucesso.' } })
    } else {
      const { error: ins } = await insertPedidoComItens({
        pedido: pedidoBase,
        itens: itensLimpos,
      })
      if (ins) {
        if (ins.includes('foto_drive_id')) {
          setErro('Erro no banco: a coluna "foto_drive_id" não existe. Por favor, execute o script SQL de migração no painel do Supabase.')
        } else {
          setErro(ins)
        }
        return
      }
      setMsg('Pedido criado.')
      limparForm()
      navigate('/pedidos/lista', { state: { msg: 'Pedido criado com sucesso.' } })
    }

    await reloadAll()
  }  useEffect(() => {
    setItensLinhas((xs) =>
      xs.map((l) =>
        !l.tipo_peca_id && primeiraPecaDisponível
          ? { ...l, tipo_peca_id: primeiraPecaDisponível }
          : l,
      ),
    )
  }, [primeiraPecaDisponível])

  useEffect(() => {
    // Scroll to top or handle query params like ?edit=id if needed later
  }, [location.hash, location.key])

  return (
    <div className="grid" style={{ gap: 12 }}>
      <header>
        <h1 style={{ fontSize: 22, letterSpacing: -0.2 }}>Pedidos</h1>
        <div className="hint">
          Padrão sugerido: <strong>R$ 15/kg</strong> com entrega em <strong>48h</strong>. Ajuste por pedido quando necessário.
        </div>
        <div className="hint" style={{ marginTop: 4, color: 'var(--accent)' }}>
          {rascunhoInicial ? 'Rascunho recuperado e salvo automaticamente neste aparelho.' : 'Seu preenchimento é salvo automaticamente neste aparelho.'}
        </div>
      </header>

      {erro ? <StatusBanner kind="error" message={erro} /> : null}
      {msg ? <StatusBanner kind="success" message={msg} /> : null}

      <section className="panel" id="criar-pedido">
        <div className="panelHeader" style={{ paddingBottom: 12, borderBottom: '1px solid var(--border)', marginBottom: 12 }}>
          <h2 style={{ fontSize: 18, color: 'var(--accent)' }}>{editandoId ? 'Editar pedido' : 'Criar pedido'}</h2>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn" type="button" onClick={limparForm}>
              Cancelar
            </button>
            <button className="btn" type="button" onClick={() => void reloadAll()} title="Recarregar" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M23 4v6h-6" />
                <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
              </svg>
              <span className="hide-mobile">Recarregar</span>
            </button>
          </div>
        </div>
        <div className="panelBody grid" style={{ gap: 12, paddingTop: 0 }}>
          <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
            <div className="field" style={{ flex: '1 1 300px' }}>
              <label htmlFor="foto">Foto da Pesagem {fotoDriveIdExistente ? '(Já existe foto no Drive)' : '(Opcional)'}</label>
              <input
                id="foto"
                type="file"
                accept="image/*"
                disabled={enviandoFoto}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) {
                    if (fotoPreview) URL.revokeObjectURL(fotoPreview)
                    setFotoFile(file)
                    setFotoPreview(URL.createObjectURL(file))
                    if (!editandoId) void salvarFotoRascunho(file).catch(() => undefined)
                  }
                }}
              />
              {fotoDriveIdExistente && (
                <div style={{ marginTop: 8 }}>
                  <a
                    href={fotoDriveIdExistente.startsWith('http')
                      ? fotoDriveIdExistente
                      : `https://drive.google.com/file/d/${fotoDriveIdExistente}/view?usp=drivesdk`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn"
                    style={{ fontSize: 12, padding: '6px 12px', display: 'inline-flex', alignItems: 'center', gap: 6, textDecoration: 'none' }}
                  >
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                      <polyline points="15 3 21 3 21 9" />
                      <line x1="10" y1="14" x2="21" y2="3" />
                    </svg>
                    Ver foto atual
                  </a>
                </div>
              )}
            </div>

            {fotoPreview && (
              <div className="field" style={{ flex: '1 1 300px', display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
                <label>Pré-visualização da Pesagem</label>
                <div style={{ position: 'relative', marginTop: 8 }}>
                  <img
                    src={fotoPreview}
                    alt="Preview da pesagem"
                    style={{ maxWidth: '100%', maxHeight: 150, borderRadius: 8, border: '1px solid var(--border)' }}
                  />
                  <button
                    type="button"
                    aria-label="Remover foto selecionada"
                    onClick={() => {
                      URL.revokeObjectURL(fotoPreview)
                      setFotoFile(null)
                      setFotoPreview(null)
                      if (!editandoId) void salvarFotoRascunho(null).catch(() => undefined)
                    }}
                    style={{
                      position: 'absolute', top: -8, right: -8,
                      background: 'var(--danger)', color: 'white', border: 'none',
                      borderRadius: '50%', width: 24, height: 24, cursor: 'pointer',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      boxShadow: 'var(--shadow)', fontWeight: 'bold'
                    }}
                  >
                    ×
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="row">
            <div className="field" style={{ maxWidth: 300 }}>
              <label htmlFor="peso">Peso total (kg)</label>
              <input id="peso" inputMode="decimal" value={pesoKg} onChange={(e) => setPesoKg(e.target.value)} />
            </div>
          </div>

          <div className="row">
            <div className="field">
              <label htmlFor="cli">Cliente</label>
              <select id="cli" value={clienteId} onChange={(e) => setClienteId(e.target.value)}>
                {clientes.length === 0 ? <option value="">Sem clientes</option> : null}
                {clientes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {!c.ativo ? '(inativo) ' : ''}
                    {formatarNomeCliente(c)}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="data">Data pedido</label>
              <input id="data" type="date" value={dataPedido} onChange={(e) => setDataPedido(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="prev">Previsão entrega</label>
              <input id="prev" type="date" value={dataPrev} onChange={(e) => setDataPrev(e.target.value)} />
            </div>
          </div>

          <AvisoPecasRetidas clienteId={clienteId} />

          <div className="row">
            <div className="field">
              <label htmlFor="status">Status</label>
              <select id="status" value={status} onChange={(e) => setStatus(e.target.value as OrderStatus)}>
                {statusOpções.map((s) => (
                  <option key={s} value={s}>
                    {s.replaceAll('_', ' ').replace(/^./, str => str.toUpperCase())}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="pagto">Pagamento</label>
              <select id="pagto" value={pagamentoStatus} onChange={(e) => setPagamentoStatus(e.target.value as PagamentoStatus)}>
                {pagamentoOpcoes.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field" style={{ alignSelf: 'end' }}>
              <label>Forma de cobrança</label>
              <div style={{ display: 'flex', background: 'var(--bg)', borderRadius: 10, padding: 4, border: '1px solid var(--border)' }}>
                <button
                  type="button"
                  onClick={() => setModoPreco('kg')}
                  style={{
                    flex: 1, padding: '8px 12px', border: 'none', borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer',
                    background: modoPreco === 'kg' ? 'var(--panel)' : 'transparent',
                    color: modoPreco === 'kg' ? 'var(--text-h)' : 'var(--muted)',
                    boxShadow: modoPreco === 'kg' ? 'var(--shadow)' : 'none',
                    transition: 'all 0.2s',
                  }}
                >
                  Por KG
                </button>
                <button
                  type="button"
                  onClick={() => setModoPreco('fixo')}
                  style={{
                    flex: 1, padding: '8px 12px', border: 'none', borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer',
                    background: modoPreco === 'fixo' ? 'var(--panel)' : 'transparent',
                    color: modoPreco === 'fixo' ? 'var(--text-h)' : 'var(--muted)',
                    boxShadow: modoPreco === 'fixo' ? 'var(--shadow)' : 'none',
                    transition: 'all 0.2s',
                  }}
                >
                  Fixo
                </button>
              </div>
            </div>
          </div>

          <div className="row">
            {modoPreco === 'kg' ? (
              <div className="field">
                <label htmlFor="precoKg">Preço por kg (R$/kg)</label>
                <input id="precoKg" inputMode="decimal" value={precoKg} onChange={(e) => setPrecoKg(e.target.value)} />
              </div>
            ) : (
              <div className="field">
                <label htmlFor="precoFixo">Preço fixo (R$)</label>
                <input id="precoFixo" inputMode="decimal" value={precoFixo} onChange={(e) => setPrecoFixo(e.target.value)} />
              </div>
            )}
            <div className="field" style={{ flex: '2 1 320px', minWidth: '100%' }}>
              <label htmlFor="obs">Observações</label>
              <textarea id="obs" rows={3} value={observacoes} onChange={(e) => setObservacoes(e.target.value)} />
            </div>
          </div>

          <div className="row">
            <div className="field">
              <label htmlFor="descVal">Desconto</label>
              <input id="descVal" inputMode="decimal" value={descontoValor} onChange={(e) => setDescontoValor(e.target.value)} />
            </div>
            <div className="field" style={{ alignSelf: 'end' }}>
              <label>Tipo de desconto</label>
              <div style={{ display: 'flex', background: 'var(--bg)', borderRadius: 10, padding: 4, border: '1px solid var(--border)' }}>
                <button
                  type="button"
                  onClick={() => setDescontoTipo('fixo')}
                  style={{
                    flex: 1, padding: '8px 12px', border: 'none', borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer',
                    background: descontoTipo === 'fixo' ? 'var(--panel)' : 'transparent',
                    color: descontoTipo === 'fixo' ? 'var(--text-h)' : 'var(--muted)',
                    boxShadow: descontoTipo === 'fixo' ? 'var(--shadow)' : 'none',
                    transition: 'all 0.2s',
                  }}
                >
                  Fixo (R$)
                </button>
                <button
                  type="button"
                  onClick={() => setDescontoTipo('percentual')}
                  style={{
                    flex: 1, padding: '8px 12px', border: 'none', borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer',
                    background: descontoTipo === 'percentual' ? 'var(--panel)' : 'transparent',
                    color: descontoTipo === 'percentual' ? 'var(--text-h)' : 'var(--muted)',
                    boxShadow: descontoTipo === 'percentual' ? 'var(--shadow)' : 'none',
                    transition: 'all 0.2s',
                  }}
                >
                  Percentual (%)
                </button>
              </div>
            </div>
          </div>

          <section className="panel" style={{ boxShadow: 'none' }}>
            <div className="panelHeader">
              <h3 style={{ fontSize: 15 }}>Peças (escolha o tipo e a quantidade)</h3>
              <button
                type="button"
                onClick={adicionarLinhaItem}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8,
                  padding: '8px 14px', borderRadius: 8,
                  border: '1px dashed var(--accent)',
                  background: 'var(--accent-bg)',
                  color: 'var(--accent)',
                  fontSize: 13, fontWeight: 600,
                  cursor: 'pointer',
                  transition: 'all 0.2s'
                }}
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
                Nova peça
              </button>
            </div>
            <div className="panelBody grid" style={{ gap: 10 }}>
               {itensLinhas.map((l) => (
                <div key={l.key} id={`item-row-${l.key}`} className="row responsive" style={{ gap: 10, borderBottom: '1px dashed var(--border)', paddingBottom: 16, marginBottom: 6 }}>
                  <div className="row" style={{ width: '100%', gap: 10, alignItems: 'end' }}>
                    <div className="field">
                      <label>Tipo peça</label>
                      <select value={l.tipo_peca_id} onChange={(e) => {
                        const v = e.target.value
                        const preco = Number(tipos.find((t) => t.id === v)?.preco_unitario ?? 0)
                        setItensLinhas((xs) => xs.map((y) => (y.key === l.key ? { ...y, tipo_peca_id: v, preco_unitario: preco } : y)))
                      }}>
                        <option value="">Escolha</option>
                        {tipos.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.nome}{Number(t.preco_unitario ?? 0) > 0 ? ` — ${formatBRL(Number(t.preco_unitario))}/un.` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>Quantidade</label>
                      <input
                        inputMode="numeric"
                        value={l.quantidade}
                        onChange={(e) => handleQuantidadeChange(l.key, e.target.value)}
                      />
                    </div>
                    <div className="field" style={{ minWidth: 150 }}>
                      <label>Preço à parte</label>
                      <div style={{ minHeight: 42, display: 'flex', alignItems: 'center', fontWeight: 700, color: Number(l.preco_unitario ?? 0) > 0 ? 'var(--accent)' : 'var(--muted)' }}>
                        {Number(l.preco_unitario ?? 0) > 0
                          ? `${formatBRL(Number(l.preco_unitario))} × ${Math.max(0, Number(l.quantidade) || 0)} = ${formatBRL(Number(l.preco_unitario) * Math.max(0, Number(l.quantidade) || 0))}`
                          : 'Incluso no preço por kg'}
                      </div>
                    </div>
                    <div className="field" style={{ minWidth: 120, alignSelf: 'end', flex: '0 0 auto' }}>
                      <label style={{ visibility: 'hidden' }}>X</label>
                      <button
                        type="button"
                        onClick={() => removerLinhaItem(l.key)}
                        style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          height: '42px', padding: '0 16px',
                          borderRadius: 8, border: '1px solid var(--danger)',
                          background: 'transparent',
                          color: 'var(--danger)',
                          cursor: 'pointer',
                          transition: 'all 0.2s'
                        }}
                        title="Remover peça"
                      >
                        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        </svg>
                      </button>
                    </div>
                  </div>

                  {/* Dynamic piece ID inputs */}
                  {l.pecas && l.pecas.length > 0 && (
                    <div style={{ width: '100%', paddingLeft: 12, marginTop: 4, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 10 }}>
                      {l.pecas.map((peca, idx) => (
                        <div key={idx} className="field" style={{ minWidth: 100 }}>
                          <label style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>ID da Peça #{idx + 1}</label>
                          <input
                            type="text"
                            placeholder="Apartamento / Bloco"
                            value={peca.id_peca}
                            onChange={(e) => {
                              const newVal = e.target.value
                              setItensLinhas((xs) =>
                                xs.map((y) => {
                                  if (y.key !== l.key) return y
                                  const updatedPecas = [...(y.pecas || [])]
                                  updatedPecas[idx] = { ...updatedPecas[idx], id_peca: newVal }
                                  return { ...y, pecas: updatedPecas }
                                })
                              )
                            }}
                            style={{ padding: '6px 10px', fontSize: 13, borderRadius: '8px' }}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
              {tipos.length === 0 ? (
                <div className="hint">Cadastre os tipos de peça na aba Peças para detalhar os itens do pedido.</div>
              ) : null}
            </div>
          </section>

          {/* Pricing summary box */}
          <div style={{
            background: 'var(--panel)',
            border: '1px solid var(--border)',
            borderRadius: '12px',
            padding: '16px',
            marginTop: '8px',
            marginBottom: '16px',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            boxShadow: 'var(--shadow)'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
              <span style={{ color: 'var(--muted)' }}>Serviço por peso/preço fixo:</span>
              <span style={{ fontWeight: 600, color: 'var(--text-h)' }}>{formatBRL(totalServico)}</span>
            </div>
            {adicionalPecas > 0 ? (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, color: 'var(--accent)' }}>
                <span>Peças cobradas à parte:</span>
                <strong>+{formatBRL(adicionalPecas)}</strong>
              </div>
            ) : null}
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14 }}>
              <span style={{ color: 'var(--muted)' }}>Valor bruto:</span>
              <span style={{ fontWeight: 600, color: 'var(--text-h)' }}>{formatBRL(totalBruto)}</span>
            </div>
            {Number(descontoValor) > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, color: 'var(--danger)' }}>
                <span>Desconto ({descontoTipo === 'percentual' ? `${descontoValor}%` : 'Fixo'}):</span>
                <span>-{formatBRL(totalBruto - totalComDesconto)}</span>
              </div>
            )}
            {totalComDesconto < PRECO_MINIMO_PEDIDO ? (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, color: 'var(--accent)' }}>
                <span>Preço mínimo por pedido:</span>
                <strong>{formatBRL(PRECO_MINIMO_PEDIDO)}</strong>
              </div>
            ) : null}
            <div style={{ height: '1px', background: 'var(--border)', margin: '4px 0' }}></div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 16, fontWeight: 700 }}>
              <span style={{ color: 'var(--text-h)' }}>Total a Pagar:</span>
              <span style={{ color: 'var(--accent)' }}>{formatBRL(totalAPagar)}</span>
            </div>
          </div>

          <button 
            className="btn btnPrimary" 
            type="button" 
            disabled={enviandoFoto} 
            onClick={() => void salvarPedido()}
            style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
          >
            {enviandoFoto ? 'Enviando foto...' : 'Salvar pedido'}
          </button>
        </div>
      </section>
    </div>
  )
}
