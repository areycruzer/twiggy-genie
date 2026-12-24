# Twiggy Genie interface

## 0. Research log

The brief combines two familiar interactions, a streaming assistant and an itemised checkout. I compared the OMO reference notes for Claude, Airbnb and Uber. The warm paper and editorial type in the Claude reference suit a chat that should feel like a small café. The illustration is an original ImageGen food print in web/biryani.webp. The layout uses StyleGallery’s supporting pane and scroll body shell. Live product screens and UI image concepts were not used.

## 1. Character

A casual Indian menu printed in dark brown on cream stock. A single saffron-red pot with rice, herbs and lime establishes the food context. Keep the icon family consistent and human decisions conspicuous.

## 2. Colour

Canvas #fffaf0, sheet #fffefb, muted surface #f6efdf, ink #2f211e, subdued text #6c5b50, rule #ded2c0, input edge #927d6c, accent #a9371e, action hover #852610, focus #14625e and success #166449. For dark mode use canvas #211c1b, sheet #2c2624, muted surface #3a3029, ink #fffaef, subdued text #d8c7b9, rule #514138, input edge #a89284, accent #ffaf88, focus #95ded3 and success #92dfb5. Accent buttons maintain a high-contrast ink pairing.

## 3. Type

Local Fraunces for titles and wordmark, local DM Sans for content, UI and tabular totals. Use 13, 14, 16, 20, 26 and 36–76 px in fluid display roles. Use normal sentence case for labels, with one roomier display title.

## 4. Layout

Layout: entry — pair the one-click demo and sign-in choices with the meal illustration, following [split screen](https://github.com/changeroa/StyleGallery/blob/main/patterns/split-sidebar/split-screen.md). The document scrolls. Stack at compact widths without clipping the illustration.
Layout: order — keep chat primary beside a [supporting pane](https://github.com/changeroa/StyleGallery/blob/main/patterns/split-sidebar/supporting-pane.md). Inside the [scroll body shell](https://github.com/changeroa/StyleGallery/blob/main/patterns/viewport-shell/scroll-body-shell.md), .transcript and .rail scroll independently. Keep the composer reachable, the rail in a dialog under 840px, and the document free of nested page-level scrolling.

Use a 4px spacing grid with 8, 12, 16, 20, 24, 32, 40, 48 and 64px gaps. Reduce surrounding whitespace on phones. Prefer 44px controls, 12px input corners, 20px panel rounding and 50% for circular buttons.

## 5. Components and screen priorities

The project kit uses native buttons, form inputs, selects, fieldsets, dialogs and Lucide icons. Buttons share hover, pressed, focus, loading and disabled states. Errors appear next to the action. Native dialogs restore focus and close on Escape.

| Flow | First action | Priorities and required content |
| --- | --- | --- |
| Entry | Try demo | Demo, log in or signup, simulation note and city choice |
| Account | Log in or sign up | Email, password, selected city and validation |
| Preferences | Save preferences | City, delivery address, diet, allergens and default budget |
| Chat | Send message | Request, readable tool calls, streamed answer, starter prompts |
| Cart | Review or confirm | Items and quantities, exact price breakdown, approximate time, delivery address, expiry and decline |
| Orders | Track | Status, amount, items, timeline and explicit cancellation |

## 6. Flow states

| Condition | Visible state | Next action and request |
| --- | --- | --- |
| Session unknown | Loading indicator | Read /api/me, offer retry on failure |
| No session | Entry | Auth or create fresh demo |
| Empty session | Starter prompts and empty cart | Send text to /api/chat |
| Generating | Streamed text and tool status | Wait for completion before allowing the next mutation |
| Preview | Server total and review details | Send approve or decline with the pending confirmation |
| Above limit | Exact amount repeated by the second action | Obtain the additional approval before placement |
| Expired or changed cart | No enabled approval | Request a fresh preview |
| Active order | Timeline | Refresh order status or explicitly cancel before cutoff |
| Failure | Error and recovery control | Refresh reads, avoid replaying writes automatically |
| Signed out | Entry | Discard private client state |

## 7. Surfaces

Single-pixel neutral rules separate the chat, cart and options. Flat opaque sheets and simple iconography keep content readable. No decorative metrics, stacked marketing panels or sample order results.

## 8. Verification

Validate the actual production bundle with fresh sessions, phone and desktop viewports, keyboard navigation, focus visibility, reflow and errors. Keep passing transport checks separate from live commerce evidence.
