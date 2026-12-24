import { ArrowUp, ArrowUpRight, Check, CircleAlert, CookingPot, LoaderCircle } from 'lucide-react'
import { useRef, useState } from 'react'
import { label, type Message, type Trace } from './types.js'

const examples = [
  'Order something spicy under ₹300',
  'Show me a light Jain lunch',
  'A dessert under ₹150',
]

export function Starters({ select }: { select: (text: string) => void }) {
  return <div className="starters">
    <img src={new URL('./biryani.webp', import.meta.url).href} alt="" />
    <h1>What are you craving?</h1>
    <p>Tell me your tastes, budget and dietary needs.</p>
    <div className="examples">{examples.map(text => <button key={text} onClick={() => select(text)}>
      {text}<ArrowUpRight aria-hidden="true" size={17} />
    </button>)}</div>
  </div>
}

function ToolActivity({ tools }: { tools: Trace[] }) {
  return <ul aria-label="Tool calls" className="tools">
    {tools.map((tool, index) => <li key={index} title={tool.name}>
      {tool.phase === 'start' ? <LoaderCircle className="spin" /> : tool.ok === false ? <CircleAlert /> : <Check />}
      {label(tool.name)}{tool.ok === false && ' failed'}
    </li>)}
  </ul>
}

export function Bubble({ message, interrupted }: { message: Message; interrupted: boolean }) {
  if (message.role === 'user') return <p className="user">{message.text}</p>
  return <div className="reply">
    <strong><CookingPot aria-hidden="true" size={20} />Genie</strong>
    {!!message.tools?.length && <ToolActivity tools={message.tools} />}
    {message.text ? <p>{message.text}</p> : <small>{interrupted ? 'Reply interrupted' : 'Working on your request…'}</small>}
  </div>
}

export function Composer({ busy, send, mode }: {
  busy: boolean; send: (text: string) => void; mode: string
}) {
  const [text, setText] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  return <div className="composer">
    <form onSubmit={e => {
      e.preventDefault()
      if (!text.trim() || busy) return
      send(text.trim())
      setText('')
      input.current?.focus()
    }}>
      <textarea ref={input} aria-label="Message Genie" placeholder="Ask Genie for a meal…" rows={2}
        value={text} maxLength={1000} onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            e.currentTarget.form?.requestSubmit()
          }
        }} />
      <button className="action icon" aria-label="Send message" title="Send message" disabled={busy || !text.trim()}>
        {busy ? <LoaderCircle className="spin" size={20} /> : <ArrowUp size={22} />}
      </button>
    </form>
    <small>{mode === 'rules' ? 'Guided mode' : 'AI chat'} · Simulated orders only</small>
  </div>
}
