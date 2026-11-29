import { jsPDF } from 'jspdf'

let fontes: Promise<[string, string]> | undefined

async function carregarFonte(arquivo: string) {
  const resposta = await fetch(`${import.meta.env.BASE_URL}fonts/${arquivo}`)
  if (!resposta.ok) throw new Error('Não foi possível carregar a fonte do relatório. Tente novamente.')
  const bytes = new Uint8Array(await resposta.arrayBuffer())
  let binario = ''
  for (let inicio = 0; inicio < bytes.length; inicio += 8192) {
    binario += String.fromCharCode(...bytes.subarray(inicio, inicio + 8192))
  }
  return btoa(binario)
}

export async function criarPdfRelatorio() {
  fontes ??= Promise.all([
    carregarFonte('NotoSans-Regular.ttf'),
    carregarFonte('NotoSans-Bold.ttf'),
  ]).catch(error => {
    fontes = undefined
    throw error
  })
  const [normal, negrito] = await fontes
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' })
  pdf.addFileToVFS('NotoSans-Regular.ttf', normal)
  pdf.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal')
  pdf.addFileToVFS('NotoSans-Bold.ttf', negrito)
  pdf.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold')
  pdf.setFont('NotoSans', 'normal')
  pdf.setLanguage('pt-BR')
  return pdf
}
