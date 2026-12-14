import { transformSync } from 'rolldown/utils'

const base = '/scripts/renderer-lab/'
const sceneQuery = '?keyboard-scene'

/** Recompile the identical shipping SVG templates against the scene factory. */
export function keyboardTransform(code, id) {
  if (id.endsWith(sceneQuery)) {
    const file = id.slice(0, -sceneQuery.length)
    if (!/\/src\/render\/keyboard\/(Highlights|Keys)\.tsx$/.test(file)) return null
    const result = transformSync(file, code, { jsx: { runtime: 'classic', pragma: 'sceneTag' } })
    if (result.errors.length) throw new Error(JSON.stringify(result.errors))
    return `import { sceneTag } from '${base}keyboard-tag.ts'\n${result.code}`
  }
  if (!id.endsWith('/src/render/keyboard/KeyboardGuide.tsx')) return null
  const source = code.replace('  const fade =', "  const Board = mountScene ? SceneBoard : 'svg'\n  const fade =")
  if (!source.includes('const Board =') || source.split('<svg\n').length !== 2 || source.split('</svg>').length !== 2) {
    throw new Error('Review the keyboard guide integration before benchmarking')
  }
  return (
    `import { mountScene } from '${base}layers.ts'\nimport { SceneBoard } from '${base}keyboard-board.tsx'\n` +
    source.replace('<svg\n', '<Board\n').replace('</svg>', '</Board>')
  )
}
