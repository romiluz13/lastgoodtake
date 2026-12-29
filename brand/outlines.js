import { readFile } from 'node:fs/promises'
import { inflateSync } from 'node:zlib'

const FONT = new URL('../site/fonts/archivo.woff2', import.meta.url)

/* Chrome writes a variable font into a PDF as Type 3 glyphs, which are plain path operators at the chosen width and weight. */
export async function outlines(chrome, text, { size, weight, stretch, spacing }) {
  const font = (await readFile(FONT)).toString('base64')
  const page = await chrome.openPage({ width: 2000, height: 800 })
  await page.evaluate(async (data, words, style) => {
    document.body.innerHTML = `<style>@font-face{font-family:Archivo;src:url(data:font/woff2;base64,${data});font-weight:100 900;font-stretch:62% 125%}@page{margin:0}body,p{margin:0}p{white-space:nowrap;font:${style.weight} ${style.size}px/1 Archivo;font-stretch:${style.stretch}%;letter-spacing:${style.spacing}em}</style><p></p>`
    document.querySelector('p').textContent = words
    await document.fonts.load(`${style.weight} ${style.size}px Archivo`, words)
  }, font, text, { size, weight, stretch, spacing })
  const { data } = await page.call('Page.printToPDF', { paperWidth: 20, paperHeight: 8, marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0, generateTaggedPDF: false })
  await page.close()

  const pdf = Buffer.from(data, 'base64')
  const source = pdf.toString('latin1')
  const stream = (object) => {
    const start = source.search(new RegExp(`(^|\\n)${object} 0 obj`))
    const head = source.indexOf('stream\n', start) + 7
    const body = pdf.subarray(head, source.indexOf('endstream', head))
    // Chrome leaves a tiny glyph, such as the space, uncompressed.
    return (source.slice(start, head).includes('/FlateDecode') ? inflateSync(body) : body).toString('latin1')
  }
  const glyphs = Object.fromEntries([...source.match(/CharProcs <<([^>]*)>>/)[1].matchAll(/\/g(\w+) (\d+) 0 R/g)].map(([, code, object]) => [code.toUpperCase(), object]))
  const content = [...source.matchAll(/(\d+) 0 obj\s*<<\/Filter \/FlateDecode/g)].map(([, object]) => stream(object)).find((body) => body.includes(' Tj'))

  let x = 0
  const letters = []
  for (const [, move, code] of content.matchAll(/([-\d.]+) 0 Td|<(\w+)> Tj/g)) {
    if (move) x += Number(move)
    else letters.push({ x, d: toPath(stream(glyphs[code.toUpperCase()]), x, size / 1000) })
  }
  return letters
}

function toPath(body, shift, scale) {
  const numbers = []
  let d = ''
  for (const token of body.split(/\s+/)) {
    const letter = { m: 'M', l: 'L', c: 'C', h: 'Z' }[token]
    if (letter) d += letter + numbers.splice(0).map((value, index) => Number((value * scale + (index % 2 ? 0 : shift)).toFixed(2))).join(' ')
    else if (token === 'd1') numbers.length = 0
    else if (token && !Number.isNaN(Number(token))) numbers.push(Number(token))
  }
  return d
}
