import { flushSync, mount as mountComponent, unmount } from 'svelte'
import type { SceneRenderer } from '../scene'
import Scene from './Scene.svelte'

export function mount(host: SVGElement): SceneRenderer {
  const scene = mountComponent(Scene, { target: host })
  return {
    update(nodes) {
      flushSync(() => scene.update(nodes))
    },
    destroy() {
      void unmount(scene)
    },
  }
}
