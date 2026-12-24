import { useState, type FormEvent } from 'react'
import { ArrowRight, LogOut, MapPin } from 'lucide-react'
import { api } from './api.js'
import { Brand, City, Modal } from './ui.js'
import { allergens, cities, diets, label, messageOf, type Profile, type Session } from './types.js'

type EntryMode = 'demo' | 'login' | 'signup'
const action = { demo: 'Try demo', login: 'Log in', signup: 'Sign up' }
const defaultProfile = { diet: 'veg', budget: 500, allergens: [] }

export function Entry({ onEntry }: { onEntry: (session: Session) => void }) {
  const [mode, setMode] = useState<EntryMode>('demo')
  const [city, setCity] = useState('Bengaluru')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  function switchMode(next: EntryMode) {
    setMode(next)
    setError('')
  }
  async function enter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    const body = mode === 'login' ? fields : { ...defaultProfile, city, ...fields }
    try {
      onEntry(await api<Session>('/auth/' + mode, body))
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(false)
    }
  }
  return <div className="welcome">
    <header><Brand />
      <nav aria-label="Account">
        {mode !== 'login' && <button className="plain" disabled={busy} onClick={() => switchMode('login')}>Log in</button>}
        {mode !== 'signup' && <button className="outline" disabled={busy} onClick={() => switchMode('signup')}>Sign up</button>}
      </nav>
    </header>
    <main className="entry">
      <div className="entry-copy">
        <h1>{mode === 'demo' ? <>What are you <em>craving?</em></> : mode === 'login' ? 'Welcome back' : 'Create an account'}</h1>
        <form className="stack" onSubmit={enter} key={mode}>
          {mode === 'demo' ? <>
            <p>Tell Genie your budget, tastes and dietary needs. Review your meal before you order.</p>
            <label className="location"><MapPin size={20} aria-hidden="true" />
              <select aria-label="City" name="city" value={city} onChange={e => setCity(e.target.value)}>
                {cities.map(name => <option key={name}>{name}</option>)}
              </select>
            </label>
          </> : <>
            <label>Email<input type="email" name="email" autoComplete="email" required /></label>
            <label>Password<input type="password" name="password" minLength={8} maxLength={128}
              placeholder={mode === 'signup' ? 'At least 8 characters' : ''}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required /></label>
            {mode === 'signup' && <City city={city} />}
          </>}
          {error && <p className="error" role="alert">{error}</p>}
          <button className="action" disabled={busy} aria-busy={busy}>
            {action[mode]}<ArrowRight size={20} aria-hidden="true" />
          </button>
        </form>
        {mode !== 'demo' && <button className="plain" disabled={busy} onClick={() => switchMode('demo')}>Back to demo</button>}
      </div>
      <img className="meal" src={new URL('./biryani.webp', import.meta.url).href} alt="A steaming pot of saffron rice, paneer and herbs" />
    </main>
    <footer>All orders are simulated. No payment or delivery.</footer>
  </div>
}

export function Preferences({ profile, save, logout, close }: {
  profile: Profile; save: (profile: Profile) => Promise<void>; logout: () => Promise<void>; close: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function run(task: () => Promise<void>) {
    setBusy(true)
    setError('')
    try { await task() } catch (reason) { setError(messageOf(reason)) } finally { setBusy(false) }
  }
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const diet = Object.keys(diets).find((value): value is Profile['diet'] => value === data.get('diet'))
    if (!diet) return
    const city = String(data.get('city'))
    const inputAddress = String(data.get('address')).trim()
    const address = city !== profile.city && inputAddress === profile.address ? city + ' city centre' : inputAddress
    void run(() => save({
      diet, city, address,
      budget: Number(data.get('budget')), allergens: data.getAll('allergens').map(String),
    }))
  }
  return <Modal title="Preferences" close={() => { if (!busy) close() }}>
    <form onSubmit={submit} className="stack">
      <City city={profile.city} />
      <label>Delivery address<input name="address" minLength={2} maxLength={200} defaultValue={profile.address} required /></label>
      <div className="pair">
        <label>Diet<select name="diet" defaultValue={profile.diet}>
          {Object.entries(diets).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
        </select></label>
        <label>Default budget (₹)<input type="number" min="1" max="100000" step="0.01"
          name="budget" defaultValue={profile.budget} required /></label>
      </div>
      <fieldset>
        <legend>Allergens to avoid</legend>
        <div className="checklist">{allergens.map(name => <label key={name}>
          <input type="checkbox" name="allergens" value={name} defaultChecked={profile.allergens.includes(name)} />
          {label(name)}
        </label>)}</div>
      </fieldset>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="action" disabled={busy}>Save preferences</button>
      <button type="button" className="plain" disabled={busy} onClick={() => void run(logout)}><LogOut size={18} />Log out</button>
    </form>
  </Modal>
}
