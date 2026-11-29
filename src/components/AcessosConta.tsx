import { useCallback, useEffect, useState } from 'react'
import { desconectarAparelho, listarAcessos, salvarLocalizacao, type AcessoConta } from '../data/acessos'
import { StatusBanner } from './StatusBanner'
import styles from './AcessosConta.module.css'

function aparelho(agente: string | null) {
  if (!agente) return 'Aparelho não identificado'
  let sistema = 'Outro sistema'
  if (/iPad|Macintosh.*Mobile/i.test(agente)) sistema = 'iPad'
  else if (/iPhone/i.test(agente)) sistema = 'iPhone'
  else if (/Android/i.test(agente)) sistema = 'Android'
  else if (/Windows/i.test(agente)) sistema = 'Windows'
  else if (/Macintosh|Mac OS X/i.test(agente)) sistema = 'Mac'
  else if (/Linux/i.test(agente)) sistema = 'Linux'

  let navegador = 'Outro navegador'
  if (/Edg|EdgiOS|EdgA/i.test(agente)) navegador = 'Edge'
  else if (/OPR|Opera|OPiOS/i.test(agente)) navegador = 'Opera'
  else if (/Firefox|FxiOS/i.test(agente)) navegador = 'Firefox'
  else if (/SamsungBrowser/i.test(agente)) navegador = 'Samsung Internet'
  else if (/Chrome|CriOS/i.test(agente)) navegador = 'Chrome'
  else if (/Safari/i.test(agente)) navegador = 'Safari'
  return `${sistema} · ${navegador}`
}

function dataHora(data: string) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short',
  }).format(new Date(data))
}

export function AcessosConta() {
  const [acessos, setAcessos] = useState<AcessoConta[]>([])
  const [loading, setLoading] = useState(true)
  const [localizando, setLocalizando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [mensagem, setMensagem] = useState<string | null>(null)
  const [desconectando, setDesconectando] = useState<string | null>(null)

  const carregar = useCallback(async () => {
    setLoading(true)
    setErro(null)
    try {
      setAcessos(await listarAcessos())
    } catch (error) {
      setErro(error instanceof Error ? error.message : 'Falha ao carregar os acessos.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    // A consulta remota atualiza o estado quando os dados retornam.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void carregar()
  }, [carregar])

  async function localizar() {
    setLocalizando(true)
    setErro(null)
    setMensagem(null)
    try {
      await salvarLocalizacao()
      setMensagem('Localização deste aparelho salva.')
      await carregar()
    } catch (error) {
      setErro(error instanceof Error ? error.message : 'Falha ao salvar a localização.')
    } finally {
      setLocalizando(false)
    }
  }

  async function desconectar(acesso: AcessoConta) {
    if (!window.confirm(`Desconectar ${aparelho(acesso.agente)}? Será necessário fazer login novamente nesse aparelho.`)) return
    setDesconectando(acesso.sessao_id)
    setErro(null)
    setMensagem(null)
    try {
      await desconectarAparelho(acesso.sessao_id, acesso.atual)
      if (!acesso.atual) {
        await carregar()
        setMensagem('Aparelho desconectado. Um novo login será necessário.')
      }
    } catch (error) {
      setErro(error instanceof Error ? error.message : 'Falha ao desconectar o aparelho.')
    } finally {
      setDesconectando(null)
    }
  }

  return (
    <section className="panel">
      <div className={styles.header}>
        <h2>Meus acessos e aparelhos</h2>
        <button className="btn" type="button" disabled={loading || localizando} onClick={() => void carregar()}>Atualizar</button>
      </div>
      <div className="panelBody grid" style={{ gap: 12 }}>
        <p className="hint" style={{ margin: 0 }}>
          Últimas 50 sessões da sua conta, com horários de Brasília. O aparelho é identificado pelo navegador.
          O último acesso é atualizado enquanto o sistema está aberto.
        </p>
        <p className="hint" style={{ margin: 0 }}>
          Salve a localização em cada aparelho para saber onde ele está sendo usado. O navegador pedirá sua permissão.
        </p>
        <button className="btn btnPrimary" type="button" disabled={localizando || loading} onClick={() => void localizar()}>
          {localizando ? 'Obtendo localização…' : 'Salvar localização deste aparelho'}
        </button>
        {erro && <StatusBanner kind="error" message={erro} />}
        {mensagem && <StatusBanner kind="success" message={mensagem} />}
        {loading && <p className="hint" role="status">Carregando acessos…</p>}
        {!loading && !erro && acessos.length === 0 && <p className="hint">Nenhum acesso registrado.</p>}
        <div className={styles.list}>
          {acessos.map(acesso => (
            <article key={acesso.sessao_id} className={styles.card}>
              <div className={styles.title}>
                <strong>{aparelho(acesso.agente)}</strong>
                {acesso.atual && <span className={styles.current}>Esta sessão</span>}
                {!acesso.ativa && <span className="hint">Sessão encerrada</span>}
              </div>
              <dl className={styles.facts}>
                <div><dt>Login</dt><dd>{dataHora(acesso.iniciado_em)}</dd></div>
                <div><dt>Último acesso</dt><dd>{dataHora(acesso.ultimo_acesso_em)}</dd></div>
                <div><dt>IP da conexão</dt><dd>{acesso.ip ?? 'Indisponível'}</dd></div>
                <div><dt>Localização salva</dt><dd>
                  {acesso.latitude !== null && acesso.longitude !== null ? (
                    <>
                      <a href={`https://www.google.com/maps?q=${acesso.latitude},${acesso.longitude}`} target="_blank" rel="noopener noreferrer">
                        Ver no mapa
                      </a>
                      <small>{acesso.localizacao_em && dataHora(acesso.localizacao_em)}{acesso.precisao_m !== null && ` · precisão de ~${Math.round(acesso.precisao_m)} m`}</small>
                    </>
                  ) : 'Localização não compartilhada'}
                </dd></div>
              </dl>
              {acesso.ativa && <button className="btn" type="button" style={{ marginTop: 14, minHeight: 44 }}
                disabled={desconectando !== null || localizando || loading}
                onClick={() => void desconectar(acesso)}>
                {desconectando === acesso.sessao_id ? 'Desconectando…' : 'Desconectar aparelho'}
              </button>}
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}
