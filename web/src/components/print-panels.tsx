import { Cpu, LayoutGrid, Ruler, Save, TriangleAlert } from 'lucide-react'
import { useRef, useState } from 'react'

import { Segmented } from '@/components/layout'
import { PresetBar } from '@/components/preset-bar'
import { Option, Panel } from '@/components/panel'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import type { Preset, Sheet } from '@/lib/api'
import { PAGE_SIZES, pageSizeOf, withPageSize } from '@/lib/page-size'
import { type layout, mm } from '@/lib/sheet'

/** A part of a panel with its own heading, such as Cutting inside Guides. */
function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-4 border-t border-line pt-4 first:border-t-0 first:pt-0">
      <div className="text-xs font-semibold text-ink-dim">{title}</div>
      {children}
    </div>
  )
}

/** A number typed in a field: the sheet changes as soon as the text is a valid value. */
export function NumberField({
  label,
  unit,
  value,
  min,
  max,
  step = 0.1,
  integer = false,
  onChange,
}: {
  label: string
  unit?: string
  value: number
  min: number
  max: number
  step?: number
  integer?: boolean
  onChange: (v: number) => void
}) {
  const [text, setText] = useState(String(value))
  const [shown, setShown] = useState(value)
  // A value changed from elsewhere, such as a preset applied, replaces what was typed.
  if (shown !== value) {
    setShown(value)
    setText(String(value))
  }
  const valid = (n: number) => Number.isFinite(n) && n >= min && n <= max && (!integer || Number.isInteger(n))
  return (
    <span className="flex items-center gap-1.5">
      <Input
        type="number"
        inputMode="decimal"
        aria-label={label}
        className={`h-7 w-full text-right text-xs max-md:min-h-11 ${valid(Number(text)) ? '' : 'border-bad'}`}
        value={text}
        min={min}
        max={max}
        step={integer ? 1 : step}
        onChange={(e) => {
          setText(e.target.value)
          const n = Number(e.target.value)
          if (e.target.value !== '' && valid(n)) {
            setShown(n)
            onChange(n)
          }
        }}
      />
      {unit ? <span className="w-7 shrink-0 text-2xs text-ink-faint">{unit}</span> : null}
    </span>
  )
}

function Pair({ children }: { children: React.ReactNode }) {
  // Side by side from 768 px; one field per row on a phone.
  return <div className="grid grid-cols-2 gap-2 max-md:grid-cols-1">{children}</div>
}

function On({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  // On a phone the hit area grows to 44 px without the track being drawn bigger.
  return (
    <Switch
      aria-label={label}
      checked={checked}
      onCheckedChange={onChange}
      className="max-md:relative max-md:after:absolute max-md:after:-inset-3.5 max-md:after:content-['']"
    />
  )
}

function setters(sheet: Sheet, onChange: (s: Sheet) => void) {
  const set =
    <K extends keyof Sheet>(key: K) =>
    (v: Sheet[K]) =>
      onChange({ ...sheet, [key]: v })
  const setCutting =
    <K extends keyof Sheet['cutting']>(key: K) =>
    (v: Sheet['cutting'][K]) =>
      onChange({ ...sheet, cutting: { ...sheet.cutting, [key]: v } })
  const setAi =
    <K extends keyof Sheet['ai']>(key: K) =>
    (v: Sheet['ai'][K]) =>
      onChange({ ...sheet, ai: { ...sheet.ai, [key]: v } })
  return { set, setCutting, setAi }
}

export function PresetPanel({
  sheet,
  presetId,
  onPreset,
}: {
  sheet: Sheet
  presetId: number | null
  onPreset: (p: Preset) => void
}) {
  return (
    <Panel id="preset" title="Preset" icon={Save} defaultOpen>
      <PresetBar sheet={sheet} presetId={presetId} onApply={onPreset} />
    </Panel>
  )
}

/** A note over settings a locked preset holds, with the way to free them. */
function Locked({ name, onUnlock }: { name: string; onUnlock: () => void }) {
  return (
    <div className="flex items-center gap-2 rounded-md border border-line bg-raised/40 px-2.5 py-1.5 text-xs text-ink-dim">
      <span className="grow">Locked by {name}</span>
      <button
        type="button"
        className="font-medium text-accent hover:underline max-md:inline-flex max-md:min-h-11 max-md:items-center"
        onClick={onUnlock}
      >
        Unlock
      </button>
    </div>
  )
}

/** The settings themselves, greyed out and still while a locked preset holds them. */
function Hold({ locked, children }: { locked: boolean; children: React.ReactNode }) {
  return (
    <fieldset disabled={locked} className="m-0 min-w-0 space-y-4 border-0 p-0 disabled:opacity-50">
      {children}
    </fieldset>
  )
}

export interface LayoutLock {
  /** The locked preset's name; none when the layout is free. */
  name: string | null
  onUnlock: () => void
}

const CUSTOM = 'Custom'

/** The standard page sizes. One picked also sets the columns and rows to the most cards that fit; Custom goes
 * to the width, to type one's own. */
function PageSizes({ sheet, onChange }: { sheet: Sheet; onChange: (s: Sheet) => void }) {
  const typing = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const name = pageSizeOf(sheet)?.name ?? CUSTOM
  return (
    <Select
      value={name}
      onValueChange={(picked) => {
        const size = PAGE_SIZES.find((s) => s.name === picked)
        typing.current = !size
        if (size) onChange(withPageSize(sheet, size))
      }}
    >
      <SelectTrigger ref={trigger} size="sm" aria-label="Page size" className="mb-2 w-full text-xs max-md:h-11!">
        <SelectValue>{name}</SelectValue>
      </SelectTrigger>
      <SelectContent
        onCloseAutoFocus={(e) => {
          if (!typing.current) return
          typing.current = false
          e.preventDefault()
          const width = trigger.current?.parentElement?.querySelector<HTMLInputElement>('input')
          width?.focus()
          width?.select()
        }}
      >
        {PAGE_SIZES.map((s) => (
          <SelectItem key={s.name} value={s.name} className={SIZE_ROW}>
            <span className="grow">{s.name}</span>
            <span className="text-ink-faint tabular-nums">
              {s.width} x {s.height} mm
            </span>
          </SelectItem>
        ))}
        <SelectItem value={CUSTOM} className={SIZE_ROW}>
          {CUSTOM}
        </SelectItem>
      </SelectContent>
    </Select>
  )
}

const SIZE_ROW = 'text-xs max-md:min-h-11 pointer-coarse:min-h-11 [&>span:last-child]:grow'

export function PagePanel({
  sheet,
  geo,
  onChange,
  lock,
}: {
  sheet: Sheet
  geo: ReturnType<typeof layout>
  onChange: (s: Sheet) => void
  lock: LayoutLock
}) {
  const { set } = setters(sheet, onChange)
  return (
    <Panel id="page" title="Page" icon={LayoutGrid} lock={lock.name}>
      {lock.name ? <Locked name={lock.name} onUnlock={lock.onUnlock} /> : null}
      <Hold locked={Boolean(lock.name)}>
        {geo.warnings.length ? (
          <ul className="space-y-1 text-xs text-bad">
            {geo.warnings.map((w) => (
              <li key={w} className="flex gap-1.5">
                <TriangleAlert className="mt-0.5 size-3 shrink-0" />
                {w}
              </li>
            ))}
            <li className="text-ink-faint">
              Largest that fits: gaps {mm(geo.maxGapX)} x {mm(geo.maxGapY)}, bleed {mm(geo.maxBleed)}
            </li>
          </ul>
        ) : null}
        <Option title="Sheet size">
          <PageSizes sheet={sheet} onChange={onChange} />
          <Pair>
            <NumberField
              label="Width"
              unit="mm"
              value={sheet.page_width_mm}
              min={50}
              max={2000}
              onChange={set('page_width_mm')}
            />
            <NumberField
              label="Height"
              unit="mm"
              value={sheet.page_height_mm}
              min={50}
              max={2000}
              onChange={set('page_height_mm')}
            />
          </Pair>
        </Option>
        <Option title="Cards across and down">
          <Pair>
            <NumberField label="Columns" value={sheet.columns} min={1} max={10} integer onChange={set('columns')} />
            <NumberField label="Rows" value={sheet.rows} min={1} max={10} integer onChange={set('rows')} />
          </Pair>
        </Option>
        <Option title="Gaps">
          <Pair>
            <NumberField
              label="Gap across"
              unit="mm"
              value={sheet.gap_x_mm}
              min={0}
              max={50}
              onChange={set('gap_x_mm')}
            />
            <NumberField
              label="Gap down"
              unit="mm"
              value={sheet.gap_y_mm}
              min={0}
              max={50}
              onChange={set('gap_y_mm')}
            />
          </Pair>
        </Option>
        <Option title="Bleed">
          <NumberField label="Bleed" unit="mm" value={sheet.bleed_mm} min={0} max={10} onChange={set('bleed_mm')} />
        </Option>
        <Option title="Offset">
          <Pair>
            <NumberField
              label="Offset across"
              unit="mm"
              value={sheet.offset_x_mm}
              min={-100}
              max={100}
              onChange={set('offset_x_mm')}
            />
            <NumberField
              label="Offset down"
              unit="mm"
              value={sheet.offset_y_mm}
              min={-100}
              max={100}
              onChange={set('offset_y_mm')}
            />
          </Pair>
        </Option>
        <Option title="Rotation">
          <NumberField
            label="Rotation"
            unit="°"
            value={sheet.rotation_deg}
            min={-90}
            max={90}
            onChange={set('rotation_deg')}
          />
        </Option>
        <Pair>
          <Option title="Page lines">
            <On label="Page lines" checked={sheet.page_lines} onChange={set('page_lines')} />
          </Option>
          <Option title="Page numbers">
            <On label="Page numbers" checked={sheet.page_numbers} onChange={set('page_numbers')} />
          </Option>
        </Pair>
      </Hold>
    </Panel>
  )
}

const PLACES = [
  { value: 'inside', label: 'Inside' },
  { value: 'centre', label: 'Centre' },
  { value: 'outside', label: 'Outside' },
] as const
const SHAPES = [
  { value: 'corners', label: 'Corners' },
  { value: 'outline', label: 'Full' },
  { value: 'ticks', label: 'Cut ticks' },
] as const
const MARKS = [
  { value: 'none', label: 'None' },
  { value: 'silhouette', label: 'Silhouette' },
] as const

/** Card guides, and the cut path and marks for the cutter. */
export function GuidesPanel({
  sheet,
  onChange,
  lock,
}: {
  sheet: Sheet
  onChange: (s: Sheet) => void
  lock: LayoutLock
}) {
  const { set, setCutting } = setters(sheet, onChange)
  return (
    <Panel id="guides" title="Guides" icon={Ruler} lock={lock.name}>
      {lock.name ? <Locked name={lock.name} onUnlock={lock.onUnlock} /> : null}
      <Hold locked={Boolean(lock.name)}>
        <Group title="Card guides">
          <Option title="Card guides">
            <On label="Card guides" checked={sheet.guides} onChange={set('guides')} />
          </Option>
          {sheet.guides ? (
            <>
              <Option title="Shape">
                <Segmented
                  label="Guide shape"
                  value={sheet.guide_shape}
                  options={SHAPES}
                  onChange={set('guide_shape')}
                />
              </Option>
              {sheet.guide_shape === 'ticks' ? null : (
                <Option title="Place">
                  <Segmented
                    label="Guide place"
                    value={sheet.guide_place}
                    options={PLACES}
                    onChange={set('guide_place')}
                  />
                </Option>
              )}
              <Option title="Colour">
                <input
                  type="color"
                  aria-label="Guide colour"
                  className="h-7 w-full cursor-pointer rounded border border-line bg-transparent disabled:cursor-default max-md:min-h-11"
                  value={sheet.guide_color}
                  onChange={(e) => set('guide_color')(e.target.value)}
                />
              </Option>
              <Pair>
                <Option title="Width">
                  <NumberField
                    label="Guide width"
                    unit="mm"
                    value={sheet.guide_width_mm}
                    min={0.05}
                    max={2}
                    step={0.05}
                    onChange={set('guide_width_mm')}
                  />
                </Option>
                {sheet.guide_shape !== 'outline' ? (
                  <Option title="Length">
                    <NumberField
                      label="Guide length"
                      unit="mm"
                      value={sheet.guide_length_mm}
                      min={0.5}
                      max={20}
                      onChange={set('guide_length_mm')}
                    />
                  </Option>
                ) : null}
              </Pair>
            </>
          ) : null}
        </Group>
        <Group title="Cutting">
          <Pair>
            <Option title="Cut path in the PDF">
              <On label="Cut path in the PDF" checked={sheet.cutting.cut_layer} onChange={setCutting('cut_layer')} />
            </Option>
            <Option title="Cut path file">
              <On label="Cut path file" checked={sheet.cutting.cut_file} onChange={setCutting('cut_file')} />
            </Option>
          </Pair>
          {sheet.cutting.cut_layer || sheet.cutting.cut_file ? (
            <Option title="Spot colour">
              <Input
                aria-label="Spot colour"
                className="h-7 text-xs max-md:min-h-11"
                value={sheet.cutting.cut_spot}
                onChange={(e) => /^[A-Za-z0-9_-]{1,40}$/.test(e.target.value) && setCutting('cut_spot')(e.target.value)}
              />
            </Option>
          ) : null}
          <Option title="Art fills the gaps">
            <On label="Art fills the gaps" checked={sheet.cutting.fill_gaps} onChange={setCutting('fill_gaps')} />
          </Option>
          <Option title="Marks">
            <Segmented label="Marks" value={sheet.cutting.marks} options={MARKS} onChange={setCutting('marks')} />
          </Option>
          {sheet.cutting.marks !== 'none' ? (
            <Option title="Marks inset">
              <NumberField
                label="Marks inset"
                unit="mm"
                value={sheet.cutting.marks_inset_mm}
                min={0}
                max={50}
                onChange={setCutting('marks_inset_mm')}
              />
            </Option>
          ) : null}
        </Group>
      </Hold>
    </Panel>
  )
}

const APPLY = [
  { value: 'all', label: 'All cards' },
  { value: 'low_res', label: 'Below export DPI' },
] as const

export function UpscalePanel({ sheet, onChange }: { sheet: Sheet; onChange: (s: Sheet) => void }) {
  const { setAi } = setters(sheet, onChange)
  return (
    <Panel id="ai" title="Upscaling" icon={Cpu}>
      <Option title="Upscale">
        <On label="Upscale" checked={sheet.ai.enabled} onChange={setAi('enabled')} />
      </Option>
      {sheet.ai.enabled ? (
        <>
          <Option title="Double pass">
            <On label="Double pass" checked={sheet.ai.double_pass} onChange={setAi('double_pass')} />
          </Option>
          <Option title="Apply to">
            <Segmented label="Apply to" value={sheet.ai.apply} options={APPLY} onChange={setAi('apply')} />
          </Option>
        </>
      ) : null}
    </Panel>
  )
}
