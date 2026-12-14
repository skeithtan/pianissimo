export interface SceneNode {
  tag: string
  key?: string | number
  attrs?: Record<string, string>
  text?: string
  children?: SceneNode[]
}

export interface SceneRenderer {
  update(nodes: SceneNode[]): void
  destroy(): void
}

export type Mount = (host: SVGElement) => SceneRenderer
export const candidates = ['current', 'vanilla', 'preact', 'svelte', 'solid', 'lit'] as const
export type Candidate = (typeof candidates)[number]
