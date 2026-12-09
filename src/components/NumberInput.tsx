import { useState, type InputHTMLAttributes } from 'react'

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange'> & {
  value: number
  /** Called with each finite number typed. The caller may clamp or ignore it. */
  onValue: (n: number) => void
}

/**
 * A number field that can be cleared and retyped. A controlled input bound
 * straight to a number snaps an emptied field back to the saved value, so
 * Backspace on "8" then typing "7" gave "87". This keeps what is being typed
 * as a draft, passes only finite numbers on, and shows the saved value again
 * when the field loses focus (so a clamped or ignored entry doesn't linger).
 */
export function NumberInput({ value, onValue, onBlur, ...rest }: Props) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <input
      {...rest}
      type="number"
      value={draft ?? String(value)}
      onChange={(e) => {
        const text = e.target.value
        setDraft(text)
        const n = Number(text)
        if (text.trim() !== '' && Number.isFinite(n)) onValue(n)
      }}
      onBlur={(e) => {
        setDraft(null)
        onBlur?.(e)
      }}
    />
  )
}
