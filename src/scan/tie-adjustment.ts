import type { Edit, Point, Tie } from './model.ts'

export type TieEdit = Extract<Edit, { kind: 'tie' }>

// Keep edits in their original order. Unchanged edit identities allow automatic
// elevation to reuse the previous DEM and the GPX preview to identify suggestions.
export class TieAdjustment {
  readonly edits: Edit[]
  private readonly original: Edit[]
  private index: number

  constructor(original: Edit[], selected: TieEdit) {
    this.original = original
    this.edits = original.slice()
    this.index = original.indexOf(selected)
  }

  get selected() {
    return this.edits[this.index] as TieEdit
  }

  select(edit: TieEdit) {
    this.index = this.edits.indexOf(edit)
  }

  place({ u, v }: Point) {
    if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return
    const source = this.original[this.index] as TieEdit
    const { lat, lon } = source.point
    this.edits[this.index] = source.point.u === u && source.point.v === v
      ? source : { kind: 'tie', point: { lat, lon, u, v } }
  }
}

export function withoutSuggestions(edits: Edit[], suggestions: Tie[] = []) {
  return edits.filter(e => e.kind !== 'tie' || !suggestions.includes(e.point))
}
