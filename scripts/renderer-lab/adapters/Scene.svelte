<svelte:options namespace="svg" />

<script lang="ts">
  import type { SceneNode } from '../scene'

  let nodes = $state.raw<SceneNode[]>([])
  const positions: symbol[] = []

  function keyOf(node: SceneNode, index: number) {
    // Keep positional children distinct even when a sibling has an explicit numeric key.
    return node.key ?? (positions[index] ??= Symbol())
  }

  export function update(next: SceneNode[]) {
    nodes = next
  }
</script>

{#snippet elements(list: SceneNode[])}
  {#each list as node, index (keyOf(node, index))}
    <svelte:element this={node.tag} {...node.attrs}>{#if node.text !== undefined}{node.text}{/if}{#if node.children}{@render elements(node.children)}{/if}</svelte:element>
  {/each}
{/snippet}

{@render elements(nodes)}
