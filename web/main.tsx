import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/dm-sans'
import '@fontsource-variable/fraunces'
import './style.css'
import { Entry } from './account.js'
import { api, RequestError } from './api.js'
import { messageOf, type Session } from './types.js'
import { Room } from './room.js'

function App() {
  const [session, setSession] = useState<Session | null>()
  const [error, setError] = useState('')
  useEffect(() => {
    api<Session>('/me').then(setSession).catch(reason => {
      if (reason instanceof RequestError && reason.status === 401) setSession(null)
      else setError(messageOf(reason))
    })
  }, [])
  if (session === undefined) return <main className="loading">
    {error ? <><p role="alert">{error}</p><button className="outline" onClick={() => location.reload()}>Retry</button></>
      : <p role="status">Opening Twiggy Genie…</p>}
  </main>
  if (!session) return <Entry onEntry={setSession} />
  return <Room session={session} update={setSession} />
}

const root = document.getElementById('root')
if (root) createRoot(root).render(<App />)
