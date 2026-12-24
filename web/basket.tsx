import { Clock3, Minus, Plus, ShoppingBasket, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { label, money, type Cart, type ChatInput, type Order, type Pending } from './types.js'
import { Modal } from './ui.js'

type CartProps = {
  cart: Cart
  busy: boolean
  change: (id: string, quantity: number) => void
  preview: () => void
  hasPreview: boolean
}

export function Basket({ cart, busy, change, preview, hasPreview }: CartProps) {
  if (!cart.items.length) return <div className="empty-cart">
    <ShoppingBasket size={36} strokeWidth={1.4} aria-hidden="true" />
    <p>Your cart is empty</p>
    <small>Ask Genie to add a dish.</small>
  </div>
  return <div className="basket">
    <h3>{cart.restaurantName}</h3>
    {cart.items.map(item => <div className="cart-item" key={item.id}>
      <div><strong>{item.name}</strong><span>{money(item.lineTotalPaise)}</span></div>
      <div><div className="stepper">
        <button className="icon" aria-label={item.quantity === 1 ? 'Remove ' + item.name : 'Decrease ' + item.name}
          title={item.quantity === 1 ? 'Remove' : 'Decrease'} disabled={busy} onClick={() => change(item.id, item.quantity - 1)}>
          {item.quantity === 1 ? <Trash2 size={16} /> : <Minus size={16} />}
        </button>
        {item.quantity}
        <button className="icon" aria-label={'Increase ' + item.name} title="Increase" disabled={busy || item.quantity >= 99}
          onClick={() => change(item.id, item.quantity + 1)}><Plus size={16} /></button>
      </div>
      <small>{money(item.pricePaise)} each</small></div>
    </div>)}
    <div className="totals">
      <span>Subtotal</span><span>{money(cart.totalPaise)}</span>
      <span>Delivery &amp; fees</span><span>{money(0)}</span>
      <strong>Total</strong><strong>{money(cart.totalPaise)}</strong>
    </div>
    <p className="eta"><Clock3 size={15} />About {cart.etaMinutes} min</p>
    <button className="outline" disabled={busy} onClick={preview}>{hasPreview ? 'Review in chat' : 'Preview order'}</button>
  </div>
}

type ApprovalProps = {
  pending: Pending
  cart: Cart
  address: string
  busy: boolean
  send: (input: ChatInput) => void
}

export function Approval({ pending, cart, address, busy, send }: ApprovalProps) {
  const [now, setNow] = useState(() => Date.now())
  const expires = Date.parse(pending.expiresAt)
  const seconds = Math.ceil((expires - now) / 1000)
  useEffect(() => {
    if (expires <= Date.now()) return
    const timer = setInterval(() => {
      const current = Date.now()
      setNow(current)
      if (current >= expires) clearInterval(timer)
    }, 1000)
    return () => clearInterval(timer)
  }, [expires])
  const high = pending.stage === 'high-spend'
  const expired = seconds <= 0 || cart.totalPaise !== pending.totalPaise || !cart.items.length
  function decide(decision: 'approve' | 'decline') {
    send({ approval: { confirmationId: pending.confirmationId, decision } })
  }
  return <section className="approval" aria-label="Order preview">
    <h3>{high ? 'Confirm the higher total' : 'Review your order'}</h3>
    <p>{cart.restaurantName}</p>
    {cart.items.map(item => <div key={item.id} className="spread">
      <span>{item.quantity} × {item.name}</span><strong>{money(item.lineTotalPaise)}</strong>
    </div>)}
    <div className="spread total"><strong>Total</strong><strong>{money(pending.totalPaise)}</strong></div>
    <small>{address} · About {cart.etaMinutes} min · No extra fees</small>
    {expired ? <>
      <p className="error">This preview is out of date.</p>
      <button className="outline" disabled={busy} onClick={() => send({ text: 'Preview my order' })}>Refresh preview</button>
    </> : <>
      {high && <p>Your order exceeds ₹2,000. Confirm {money(pending.totalPaise)} again to place it.</p>}
      <small role="timer">Expires in {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</small>
      <div className="actions">
        <button className="action" onClick={() => decide('approve')} disabled={busy}>
          {high ? 'Confirm high spend' : 'Confirm order'}
        </button>
        <button className="plain" onClick={() => decide('decline')} disabled={busy}>Decline</button>
      </div>
    </>}
  </section>
}

export function Orders({ orders, cancel, busy }: {
  orders: Order[]; cancel: (id: string) => void; busy: boolean
}) {
  const [confirming, setConfirming] = useState<Order>()
  if (!orders.length) return null
  return <section className="orders">
    <h2>Orders</h2>
    {orders.map(order => <article key={order.orderId}>
      <div className="spread"><strong>{order.cart.restaurantName}</strong><strong>{money(order.totalPaise)}</strong></div>
      <p className="status">{label(order.status)}</p>
      <details><summary>Track order</summary>
        <p>{order.cart.items.map(i => i.quantity + ' × ' + i.name).join(', ')}</p>
        {order.timeline.map(step => <div key={step.status} className="spread">
          <span className="capitalize">{label(step.status)}</span>
          <time dateTime={step.at}>{new Date(step.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</time>
        </div>)}
      </details>
      {order.canCancel && <button className="plain danger" onClick={() => setConfirming(order)} disabled={busy}>Cancel order</button>}
    </article>)}
    {confirming && <Modal title="Cancel this order?" close={() => setConfirming(undefined)}>
      <p>{confirming.cart.restaurantName} · {money(confirming.totalPaise)}</p>
      <div className="actions">
        <button className="outline" onClick={() => setConfirming(undefined)}>Keep order</button>
        <button className="plain danger" onClick={() => {
          setConfirming(undefined)
          cancel(confirming.orderId)
        }}>Yes, cancel order</button>
      </div>
    </Modal>}
  </section>
}
