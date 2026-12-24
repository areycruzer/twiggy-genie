import { useEffect, useRef, useState } from 'react'
import { MapPin, Settings2, ShoppingBasket } from 'lucide-react'
import { api, RequestError, streamChat } from './api.js'
import { Preferences } from './account.js'
import { Approval, Basket, Orders } from './basket.js'
import { Bubble, Composer, Starters } from './conversation.js'
import { Brand, Modal } from './ui.js'
import { diets, messageOf, money } from './types.js'
import type { Cart, ChatInput, History, Message, Order, Pending, Session, Trace } from './types.js'

type Props = { session: Session; update: (session: Session | null) => void }

export function Room({ session: { mode, profile }, update }: Props) {
  const [messages, setMessages] = useState<Message[]>([])
  const [pending, setPending] = useState<Pending | null>(null)
  const [cart, setCart] = useState<Cart>()
  const [orders, setOrders] = useState<Order[]>([])
  const [panel, setPanel] = useState<'cart' | 'profile' | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [statusError, setStatusError] = useState('')
  const transcript = useRef<HTMLDivElement>(null)
  const lock = useRef(false)

  function report(reason: unknown) {
    if (reason instanceof RequestError && reason.status === 401) update(null)
    else setError(messageOf(reason))
  }

  async function sync(history: boolean) {
    const [freshCart, { orders: freshOrders }, turns] = await Promise.all([
      api<Cart>('/cart'), api<{ orders: Order[] }>('/orders'),
      history ? api<History>('/chat/history') : undefined,
    ])
    setCart(freshCart)
    setOrders(freshOrders)
    setStatusError('')
    if (turns) {
      setMessages(turns.messages)
      setPending(turns.pending)
    }
  }

  async function run(task: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setError('')
    setBusy(true)
    try { await task() }
    catch (reason) {
      setPanel(null)
      setPending(null)
      report(reason)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  useEffect(() => {
    void run(() => sync(true))
  }, [])

  const tracking = orders.some(order => !['DELIVERED', 'CANCELLED'].includes(order.status))
  useEffect(() => {
    if (!tracking || busy) return
    let stopped = false
    let stream: EventSource | undefined
    let next: ReturnType<typeof setTimeout>
    function fallback() {
      stream?.close()
      clearTimeout(next)
      if (!stopped) next = setTimeout(() => void poll(), 5_000)
    }
    function connect() {
      if (typeof EventSource === 'undefined') return fallback()
      const source = new EventSource('/api/orders/stream')
      stream = source
      function watch() {
        clearTimeout(next)
        next = setTimeout(fallback, 15_000)
      }
      watch()
      source.addEventListener('heartbeat', watch)
      source.onmessage = event => {
        if (stopped) return
        const fresh: { orders: Order[] } = JSON.parse(event.data)
        setOrders(fresh.orders)
        setStatusError('')
        watch()
      }
      source.onerror = fallback
    }
    async function poll() {
      try {
        const fresh = await api<{ orders: Order[] }>('/orders')
        if (!stopped) {
          setOrders(fresh.orders)
          setStatusError('')
        }
      } catch (reason) {
        if (!stopped) setStatusError('Tracking paused. Retrying… ' + messageOf(reason))
      } finally {
        if (!stopped) connect()
      }
    }
    connect()
    return () => { stopped = true; stream?.close(); clearTimeout(next) }
  }, [tracking, busy])

  function scrollToBottom() {
    const node = transcript.current
    if (node) node.scrollTop = node.scrollHeight
  }
  useEffect(scrollToBottom, [messages, pending, busy])

  function send(input: ChatInput) {
    void run(async () => {
      setPanel(null)
      const user = 'text' in input ? input.text : input.approval.decision === 'approve' ? 'Yes' : 'Decline'
      const prefix: Message[] = [...messages, { role: 'user', text: user }]
      let text = ''
      const tools: Trace[] = []
      function publish() {
        setMessages([...prefix, { role: 'assistant', text, tools: [...tools] }])
      }
      setPending(null)
      publish()
      const request = 'text' in input && pending ? { ...input, visibleConfirmationId: pending.confirmationId } : input
      await streamChat(request, event => {
        switch (event.type) {
          case 'text':
            text += event.text
            publish()
            break
          case 'tool': {
            const start = tools.findIndex(t => t.name === event.name && t.phase === 'start')
            if (event.phase === 'complete' && start >= 0) tools[start] = event
            else tools.push(event)
            publish()
            break
          }
          case 'state':
            setPending(event.pending)
            if (event.cart) setCart(event.cart)
            break
        }
      })
      const [, refreshed] = await Promise.all([sync(false), api<Session>('/me')])
      update(refreshed)
    })
  }

  const count = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0
  const side = cart && <>
    <Basket cart={cart} busy={busy} hasPreview={Boolean(pending)}
      preview={() => {
        setPanel(null)
        if (pending) scrollToBottom()
        else send({ text: 'Preview my order' })
      }}
      change={(dishId, quantity) => void run(async () => {
        const change = quantity ? { operation: 'set', quantity } : { operation: 'remove' }
        const next = await api<Cart>('/cart', { dishId, ...change, expectedRevision: cart.revision })
        setCart(next)
        setPending(null)
      })} />
    {statusError && <p className="error" role="alert">{statusError}</p>}
    <Orders orders={orders} busy={busy} cancel={id => void run(async () => {
      await api('/orders/' + id + '/cancel', {})
      await sync(false)
    })} />
  </>

  return <div className="app">
    <header>
      <Brand />
      <nav aria-label="Delivery and account">
        <button className="plain location-link" disabled={busy} onClick={() => setPanel('profile')}>
          <MapPin size={18} />{profile.city}
        </button>
        <button aria-label="Preferences" className="outline" title="Preferences" disabled={busy}
          onClick={() => setPanel('profile')}><Settings2 size={19} /><span className="wide">Preferences</span>
        </button>
        <button aria-label={`Cart, ${count} items`} className="outline mobile" title="Cart" onClick={() => setPanel('cart')}>
          <ShoppingBasket size={19} />{count}
        </button>
      </nav>
    </header>
    <main className="room">
      <div className="chat">
        <div className="context">
          <span className="small-city">{profile.city}</span>
          <span>{diets[profile.diet]}</span>
          <span>Budget {money(profile.budget * 100)}</span>
          {!!profile.allergens.length && <span>Avoid {profile.allergens.join(', ').replaceAll('_', ' ')}</span>}
        </div>
        <div className="transcript" ref={transcript} tabIndex={0} aria-label="Conversation">
          <div className="thread">
            {!cart && busy && <p role="status">Loading your order…</p>}
            {cart && messages.length === 0 && <Starters select={text => send({ text })} />}
            <div role="log" aria-label="Messages" aria-live="polite">
              {messages.map((message, index) => <Bubble message={message} interrupted={!busy} key={index} />)}
            </div>
            {cart && pending && <Approval cart={cart} pending={pending} busy={busy} send={send} address={profile.address} />}
            {error && <div role="alert" className="error">
              <p>{error}</p>
              <button className="outline" disabled={busy} onClick={() => void run(() => sync(true))}>Refresh conversation</button>
            </div>}
          </div>
        </div>
        <Composer mode={mode} busy={busy || !cart} send={text => send({ text })} />
      </div>
      <aside className="rail">
        <h2><ShoppingBasket aria-hidden="true" size={24} />Cart</h2>
        {side}
      </aside>
    </main>
    {panel === 'cart' && <Modal title="Cart" close={() => setPanel(null)}>{side}</Modal>}
    {panel === 'profile' && <Preferences profile={profile} close={() => setPanel(null)}
      save={async next => {
        const session = await api<Session>('/profile', next, 'PATCH')
        update(session)
        setPanel(null)
        setPending(null)
        await run(() => sync(true))
      }}
      logout={async () => {
        await api('/auth/logout', {})
        update(null)
      }} />}
  </div>
}
