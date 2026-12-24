/** Builders for tests: a sheet, a card and a deck card, each with any field set otherwise. */
import type { Sheet } from '@/lib/api'
import type { Board, CardView, DeckCard } from '@/lib/decks'

/** A sheet with page lines and 1 mm bleed, with any change. */
export function sheet(change: Partial<Sheet> = {}): Sheet {
  return {
    page_width_mm: 320,
    page_height_mm: 470,
    columns: 4,
    rows: 5,
    bleed_mm: 1,
    gap_x_mm: 2.5,
    gap_y_mm: 2.5,
    dpi: 1200,
    dpi_auto: false,
    offset_x_mm: 0,
    offset_y_mm: 0,
    rotation_deg: 0,
    page_lines: true,
    page_numbers: true,
    guides: false,
    guide_color: '#39ff14',
    guide_width_mm: 0.3,
    guide_shape: 'corners',
    guide_length_mm: 3,
    guide_place: 'centre',
    cutting: {
      cut_layer: false,
      cut_file: false,
      fill_gaps: false,
      cut_spot: 'CutContour',
      marks: 'none',
      marks_inset_mm: 15.5,
    },
    ai: { enabled: false, double_pass: false, apply: 'low_res' },
    art: { contributors: [], tags: [], text: '', language: 'EN', min_dpi: null },
    ...change,
  }
}

let next = 0

export function card(change: Partial<CardView> = {}): CardView {
  next += 1
  return {
    id: `card-${next}`,
    oracle_id: `oracle-${next}`,
    name: `Card ${next}`,
    mana_cost: '',
    cmc: 0,
    type_line: 'Artifact',
    colors: [],
    color_identity: [],
    set: 'tst',
    set_name: 'Test',
    collector_number: String(next),
    rarity: 'common',
    lang: 'en',
    layout: 'normal',
    oracle_text: '',
    flavor_name: null,
    image: null,
    back_image: null,
    legalities: { commander: 'legal' },
    price_usd: null,
    produced_mana: [],
    game_changer: false,
    artist: 'Someone',
    frame: '2015',
    frame_effects: [],
    border_color: 'black',
    full_art: false,
    edhrec_rank: null,
    released_at: '2020-01-01',
    prices: null,
    keywords: [],
    power: null,
    toughness: null,
    loyalty: null,
    reserved: false,
    ...change,
  }
}

export function deckCard(change: Partial<CardView>, quantity = 1, board: Board = 'main'): DeckCard {
  next += 1
  return { id: next, board, quantity, category: null, position: next, card: card(change) }
}
