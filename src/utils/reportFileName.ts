// Mantém os nomes dos arquivos compatíveis com o compartilhamento do celular.
// A identificação no conteúdo do relatório continua com os acentos originais.
export function nomeArquivoRelatorio(nomeCliente: string, prefixo: 'fechamento' | 'fatura' | 'cobranca' = 'fechamento') {
  const nome = nomeCliente.normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `${prefixo}-${nome || 'cliente'}`
}
