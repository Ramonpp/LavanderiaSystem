// Mantém os nomes dos arquivos compatíveis com o compartilhamento do celular.
// A identificação no conteúdo do relatório continua com os acentos originais.
function trechoSeguro(valor: string) {
  return valor.normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function nomeArquivoRelatorio(
  nomeCliente: string,
  apartamento?: string | null,
  bloco?: string | null,
) {
  const nome = trechoSeguro(nomeCliente) || 'cliente'
  const local = [apartamento, bloco]
    .map((valor) => trechoSeguro(valor?.trim() || ''))
    .filter(Boolean)

  return ['Fechamento', nome, ...local].join('-')
}
