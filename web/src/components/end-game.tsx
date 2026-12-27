/** What the End game window holds, at the table and on the Games page alike: who won or a draw, then Save
 * game. Each of the two draws its own frame and header round it. */

import { CloudOff } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { colourHex, seatPalette } from '@/lib/players'

const CHOICE =
  'flex min-h-11.5 cursor-pointer items-center gap-3 rounded-md border border-line px-3 text-sm font-normal text-ink transition-colors hover:bg-accent-bg has-data-[state=checked]:border-accent has-data-[state=checked]:bg-accent/20'

export function EndGame({
  seats,
  busy,
  error,
  kept,
  onSave,
  onDone,
}: {
  seats: readonly { name: string; colour: string; life: number; out: boolean }[]
  busy: boolean
  /** The server's words when it refused the game. */
  error: string | null
  /** The server gave no answer: the game waits on this device, and there is nothing left to pick. */
  kept: boolean
  onSave: (winner: number | null) => void
  /** Leaves the window once the game is kept on this device. */
  onDone: () => void
}) {
  // The chosen outcome: a seat's number, "draw", or nothing picked yet.
  const [picked, setPicked] = useState('')
  const palette = seatPalette(seats)
  return (
    <>
      <RadioGroup
        aria-label="Who won"
        className="min-h-0 gap-2 overflow-y-auto p-3"
        value={picked}
        onValueChange={setPicked}
        disabled={busy || kept}
      >
        {seats.map((seat, i) => (
          <Label key={i} className={CHOICE}>
            <RadioGroupItem value={String(i)} />
            <span
              aria-hidden
              className="size-3 shrink-0 rounded-full"
              style={{ backgroundColor: palette[i] ?? colourHex(seat.colour) }}
            />
            <span className="min-w-0 grow truncate">{seat.name} wins</span>
            <span className="shrink-0 text-ink-dim">{seat.out ? 'Out' : seat.life}</span>
          </Label>
        ))}
        <Label className={CHOICE}>
          <RadioGroupItem value="draw" />
          Draw
        </Label>
      </RadioGroup>
      <div className="flex shrink-0 flex-col gap-2.5 border-t border-line p-3">
        {error ? (
          <p role="alert" className="text-xs text-bad">
            {error}
          </p>
        ) : null}
        {kept ? (
          <>
            <p role="status" className="flex gap-2 text-xs text-wait">
              <CloudOff className="size-3.5 shrink-0" aria-hidden />
              No answer from the server. The game is kept on this device and sent later.
            </p>
            <Button className="min-h-11 w-full" onClick={onDone}>
              Back to Games
            </Button>
          </>
        ) : (
          <Button
            className="min-h-11 w-full"
            disabled={picked === '' || busy}
            onClick={() => onSave(picked === 'draw' ? null : Number(picked))}
          >
            Save game
          </Button>
        )}
      </div>
    </>
  )
}
