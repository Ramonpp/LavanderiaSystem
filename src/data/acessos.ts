import { supabase } from '../lib/supabase'

export type AcessoConta = {
  sessao_id: string
  iniciado_em: string
  ultimo_acesso_em: string
  agente: string | null
  ip: string | null
  latitude: number | null
  longitude: number | null
  precisao_m: number | null
  localizacao_em: string | null
  atual: boolean
  ativa: boolean
  encerrado_em: string | null
}

export function registrarAcesso() {
  return supabase.rpc('registrar_acesso')
}

export async function desconectarAparelho(sessaoId: string, atual: boolean) {
  const { error } = await supabase.rpc('desconectar_aparelho', { p_sessao: sessaoId })
  if (error) throw new Error(error.message)
  if (atual) await supabase.auth.signOut({ scope: 'local' })
}

export async function listarAcessos() {
  const registro = await registrarAcesso()
  if (registro.error) throw new Error(registro.error.message)
  const { data, error } = await supabase.rpc('listar_acessos')
  if (error) throw new Error(error.message)
  return (data ?? []) as AcessoConta[]
}

export async function salvarLocalizacao() {
  if (!navigator.geolocation) throw new Error('Este navegador não oferece localização.')
  const posicao = await new Promise<GeolocationPosition>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, (erro) => {
      reject(new Error(erro.code === 1
        ? 'Permita o acesso à localização nas configurações do navegador.'
        : 'Não foi possível obter a localização. Tente novamente.'))
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 })
  })
  const { error } = await supabase.rpc('registrar_acesso', {
    p_latitude: posicao.coords.latitude,
    p_longitude: posicao.coords.longitude,
    p_precisao: posicao.coords.accuracy,
  })
  if (error) throw new Error(error.message)
}
