import { msg } from '../../i18n/messages'
/**
 * The Keep time count-in (rhythm mode, DECISIONS P13) for assistive technology: the beats left
 * (`ui.countIn`) as a status. What is seen is on the score: the cursor's run-up, the first bar lit
 * while the rest fades, and the dots over the first note (`render/shared/countIn.ts`).
 */
export function CountIn({ beats }: { readonly beats: number | null }) {
  if (beats === null) return null
  return (
    <div class="visually-hidden" role="status" aria-label={msg('Count-in: {0}', beats)} data-testid="count-in">
      {beats}
    </div>
  )
}
