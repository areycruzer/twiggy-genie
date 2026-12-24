export const cities = ['Bengaluru', 'Mumbai', 'Delhi', 'Chennai', 'Hyderabad', 'Pune']
export const diets = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-vegetarian' }
export const allergens = ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']

export type Profile = {
  city: string
  diet: keyof typeof diets
  address: string
  budget: number
  allergens: string[]
}

export type Session = { profile: Profile; mode: 'model' | 'rules' }
export type CartItem = {
  name: string
  id: string
  quantity: number
  lineTotalPaise: number
  pricePaise: number
}

export type Cart = {
  items: CartItem[]
  restaurantName: string | null
  totalPaise: number
  etaMinutes: number
  revision: number
}

export type Order = {
  orderId: string
  canCancel: boolean
  cart: Cart
  totalPaise: number
  createdAt: string
  status: string
  timeline: { status: string; at: string }[]
}
export type Pending = {
  confirmationId: string
  totalPaise: number
  stage: 'initial' | 'high-spend'
  expiresAt: string
}

export type Trace = { name: string; phase: 'start' | 'complete'; ok?: boolean }
export type Message = { role: 'user' | 'assistant'; text: string; tools?: Trace[] }
export type History = { messages: Message[]; pending: Pending | null }
export type ChatInput = { text: string; visibleConfirmationId?: string } | {
  approval: { confirmationId: string; decision: 'approve' | 'decline' }
}
export type StreamEvent =
  | { type: 'text'; text: string }
  | ({ type: 'tool' } & Trace)
  | { type: 'state'; pending: Pending | null; cart?: Cart; order?: Order }
  | { type: 'error'; message: string }
  | { type: 'done' }

const rupees = new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2,
})
export const money = (paise: number) => rupees.format(paise / 100)
export const label = (name: string) => name.replaceAll('_', ' ').toLowerCase()
export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong. Please refresh.'
