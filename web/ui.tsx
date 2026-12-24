import { useEffect, useId, useRef, type ReactNode } from 'react'
import { CookingPot, X } from 'lucide-react'
import { cities } from './types.js'

export function Brand() {
  return <span className="brand"><CookingPot aria-hidden="true" size={31} strokeWidth={2.2} />Twiggy Genie</span>
}

export function City({ city }: { city: string }) {
  return <label>City
    <select name="city" defaultValue={city}>
      {cities.map(name => <option key={name}>{name}</option>)}
    </select>
  </label>
}

export function Modal({ title, close, children }: {
  title: string; close: () => void; children: ReactNode
}) {
  const headingId = useId()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return <dialog ref={ref} aria-labelledby={headingId} onCancel={e => {
    e.preventDefault()
    close()
  }}>
    <div className="sheet-title">
      <h2 id={headingId}>{title}</h2>
      <button className="icon" aria-label="Close" title="Close" onClick={close}><X /></button>
    </div>
    {children}
  </dialog>
}
