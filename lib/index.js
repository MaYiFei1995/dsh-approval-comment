// dsh-approval-plugin — host half.
//
// Behaviors, implemented on top of the approval seam without touching core:
//
//   1. Observe every approval decision by wrapping the answerer chain
//      (`approval/request` with `prepend: true`). `next()` delegates to the
//      built-in web answerer, which shows the approval UI; we then post-process
//      the outcome.
//
//   2. One-shot grant (grant-next): when the user attaches a "say some" comment
//      to an approval decision (allow or reject), the comment is steered into
//      the current turn and the model is expected to act on it — possibly by
//      issuing another privileged call with adjusted arguments. That follow-up
//      call would otherwise re-prompt. We detect the comment (the agent inbox
//      has pending input at decision time) and grant ONE automatic `allowed-once`
//      for the agent's next approval request, so the whole exchange completes in
//      a single approval prompt.
//
//   3. Stop-on-reject through `agent/pre-step`:
//        - plain rejection (no comment) → reject the step (`{ kind: 'reject' }`),
//          terminating the current turn (stop, wait for the user).
//        - rejection with a comment → the comment arrives as steering input in
//          this step's messages, so we let the step through; the model sees
//          "rejected" + the comment and adjusts, then continues automatically.
//
// `approval/policy = 'never'` rejections never reach the answerer chain (the
// approval service short-circuits before the waterfall), so unattended/CI runs
// are unaffected.

export const name = 'dsh-approval-plugin'
export const inject = []

/** Agent ids whose most recent approval decision was a plain human rejection. */
const rejected = new Set()

/** Agent ids granted one automatic approval for their next privileged call. */
const grantNext = new Set()

export function apply(ctx) {
  ctx.on(
    'approval/request',
    async (req, next) => {
      // One-shot grant: the user commented on the previous approval and the
      // model is now re-issuing the adjusted call — let it through without a
      // second prompt.
      if (grantNext.has(req.agent.id)) {
        grantNext.delete(req.agent.id)
        return 'allowed-once'
      }

      let outcome
      try {
        outcome = await next()
      } catch {
        outcome = 'unavailable'
      }

      if (outcome === 'rejected' || outcome === 'cancelled') {
        rejected.add(req.agent.id)
      }

      // A pending comment (steered into the inbox before the answer) means the
      // user adjusted the request; authorize the model's next privileged call so
      // the adjustment runs without a second approval prompt.
      if (
        (outcome === 'allowed-once' || outcome === 'rejected') &&
        req.agent.inbox.hasPending
      ) {
        grantNext.add(req.agent.id)
      }

      return outcome
    },
    { prepend: true },
  )

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    if (!rejected.has(payload.agent.id)) return decision
    rejected.delete(payload.agent.id)

    // A fresh user message already claimed for this step (the "say some" text
    // delivered as steering input) means the model should process it and keep
    // going — adjust-and-continue, not stop. Tool results are not part of
    // payload.messages (they enter the request separately), so any user-role
    // message here is genuine human steering/input.
    const hasFreshUserInput = payload.messages.some((message) => message.role === 'user')
    if (hasFreshUserInput) return decision

    return { kind: 'reject' }
  })
}
