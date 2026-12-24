import { Router } from 'express';
import { z } from 'zod';
import { verifyIdentity } from './auth.js';
import { acquireTurn, finishTurn, history, latestOrder, releaseTurn } from './conversation.js';
import { errorDetails, HttpError } from './http.js';
import { explicitAssent } from './intent.js';
import { emptyUsage, inferIntent } from './model.js';
import { withMcp } from './mcp.js';
import { decideApproval, runTurn } from './agent.js';
import type { Outcome } from './agent.js';
import { getProfile } from './profile.js';

const request = z.union([
  z.object({ text: z.string().trim().min(1).max(1200), visibleConfirmationId: z.string().uuid().optional() }).strict(),
  z.object({ approval: z.object({ confirmationId: z.string().uuid(), decision: z.enum(['approve', 'decline']) }).strict() }).strict(),
]);
export const chat = Router();

chat.get('/chat/history', async (req, res) => {
  const { userId } = await verifyIdentity(req, 'web');
  res.json(await history(userId));
});

chat.post('/chat', async (req, res) => {
  const { userId } = await verifyIdentity(req, 'web');
  const input = request.parse(req.body);
  const turn = await acquireTurn(userId);
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const signal = controller.signal;
  const publish = (value: Record<string, unknown>) => {
    if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(value) + '\n');
  };
  const text = 'text' in input ? input.text : input.approval.decision === 'approve' ? 'Yes, confirm.' : 'No, keep the cart.';
  const decision = 'approval' in input ? input.approval.decision : explicitAssent(text);
  let usage = emptyUsage();
  let completed = false;
  res.status(200).set({
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  const heartbeat = setInterval(() => publish({ type: 'ping' }), 5000);
  try {
    let result: Outcome;
    const visibleId = 'approval' in input ? input.approval.confirmationId : input.visibleConfirmationId;
    if (decision && (!turn.pending || visibleId !== turn.pending.confirmationId)) {
      throw new HttpError('STALE_CONFIRMATION', 'This preview is no longer active. Review your cart again before placing an order.', 409);
    }
    const saved = await history(userId);
    const prior = saved.messages.filter(message => message.role === 'user').at(-1)?.text;
    if (decision && turn.pending) {
      const pending = turn.pending;
      result = await withMcp({ userId, signal, trace: (name, phase, ok) => publish({ type: 'tool', name, phase, ok }) },
        call => decideApproval(call, pending, decision));
    } else {
      const profile = await getProfile(userId);
      const { plan, usage: modelUsage } = await inferIntent(text, signal);
      usage = modelUsage;
      result = await withMcp({ userId, signal, trace: (name, phase, ok) => publish({ type: 'tool', name, phase, ok }) },
        async call => {
          if (/^(?:preview(?: (?:my|the) (?:order|cart))?|show me (?:my|the) cart|checkout|review (?:(?:my|the) )?(?:order|cart))[.!? ]*$/i.test(text)) {
            const preview = await call('preview_order', {});
            return { text: `Your cart preview is ₹${preview.totalPaise / 100}. Would you like me to place the simulated order?`,
              pending: { confirmationId: preview.confirmationId, totalPaise: preview.totalPaise, expiresAt: preview.expiresAt,
                stage: 'initial', secondRequired: preview.requiresSecondConfirmation }, cart: preview };
          }
          return runTurn({ userId, text, call, profile, hints: plan, previous: turn.previous, latestOrderId: await latestOrder(userId, text), previousUserText: prior });
        });
    }
    await finishTurn(userId, turn.id, result, text);
    completed = true;
    const chunks = result.text.match(/[^\n]*(?:\n|$)/g)?.filter(Boolean) ?? [result.text];
    for (const chunk of chunks) publish({ type: 'text', text: chunk });
    publish({ type: 'state', pending: result.pending, cart: result.cart, order: result.order });
  } catch (error) {
    if (!signal.aborted) {
      const { code, message, status } = errorDetails(error);
      if (status >= 500) console.error('Chat turn failed:', error instanceof Error ? error.name : typeof error);
      if (status < 500 && code !== 'STALE_CONFIRMATION') {
        const textResult = { text: message, pending: null };
        await finishTurn(userId, turn.id, textResult, text);
        completed = true;
        publish({ type: 'text', text: message });
        publish({ type: 'state', pending: null });
      } else {
        publish({ type: 'error', code, message });
      }
    }
  } finally {
    clearInterval(heartbeat);
    try {
      if (!completed) await releaseTurn(userId, turn.id);
      publish({ type: 'done', usage });
      res.end();
    } catch (error) {
      if (!res.destroyed) res.destroy(error instanceof Error ? error : undefined);
    }
  }
});
