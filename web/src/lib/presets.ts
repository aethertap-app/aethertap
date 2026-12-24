import { useQuery } from '@tanstack/react-query'

import { api, type Preset, type Sheet } from '@/lib/api'

export const PRESETS = ['presets'] as const

/** What a copy of a preset is called: the preset's name with " copy" behind. */
export const copyPresetName = (name: string) => `${name} copy`

/** The preset's page setup with the print's own art, upscaling and DPI: a preset holds only the
 * page setup, the rest belongs to the print. */
export function withPageSetup(sheet: Sheet, preset: Sheet): Sheet {
  return {
    ...preset,
    art: sheet.art,
    ai: sheet.ai,
    dpi: sheet.dpi,
    dpi_auto: sheet.dpi_auto,
  }
}

/** Whether a print's layout is held by a locked preset: the preset it uses, when that one is locked. */
export function useLockedPreset(presetId: number | null) {
  const presets = useQuery({ queryKey: PRESETS, queryFn: () => api<Preset[]>('/api/presets') })
  const current = presets.data?.find((p) => p.id === presetId)
  return current?.locked ? current : null
}
