/** Four distinct notes, encoded in each of the supported grand staff layouts. */
export function duetXml(staves: number[]) {
  const list = staves.map((_, i) => `<score-part id="P${i}"><part-name>Piano</part-name></score-part>`).join('')
  let staff = 0
  const parts = staves
    .map((count, i) => {
      const notes = Array.from({ length: count }, (_, s) => {
        const step = 'CDEF'[staff++]
        return `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>4</duration><voice>${s % 2 ? 5 : 1}</voice><type>whole</type><staff>${s + 1}</staff></note>`
      }).join('<backup><duration>4</duration></backup>')
      return `<part id="P${i}"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>${count}</staves></attributes><sound tempo="80"/>${notes}</measure></part>`
    })
    .join('')
  return `<score-partwise version="4.0"><part-list>${list}</part-list>${parts}</score-partwise>`
}
