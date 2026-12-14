declare module '*?keyboard-scene' {
  type Build = (props: unknown) => import('./scene').SceneNode | null
  export const KeyLayer: Build
  export const Landmarks: Build
  export const KeyBars: Build
  export const KeyLabels: Build
  export const RollArrow: Build
}
