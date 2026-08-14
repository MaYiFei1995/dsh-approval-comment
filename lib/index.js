// dsh-approval-plugin — host half.
//
// Two behaviors, both implemented on top of the approval seam without touching
// core:
//
//   1. Observe every approval decision by wrapping the answerer chain
//      (`approval/request` with `prepend: true`). `next()` delegates to the
//      built-in web answerer, which shows the approval UI; we then post-process
//      the outcome. A human rejection (or cancellation) is remembered per
//      agent.
//
//   2. Enforce the four-quadrant behavior through `agent/pre-step`:
//        - plain rejection (no comment) → reject the step (`{ kind: 'reject' }`),
//          terminating the current turn (stop, wait for the user).
//        - rejection with a comment → the comment arrives as steering input in
//          this step's messages, so we let the step through; the model sees
//          "rejected" + the comment and adjusts, then continues automatically.
//
// `approval/policy = 'never'` rejections never reach the answerer chain (the
// approval service short-circuits before the waterfall), so unattended/CI runs
// are unaffected by the stop guard.

export const name = 'dsh-approval-plugin'
export const inject = []

/** Agent ids whose most recent approval decision was a human rejection. */
const rejected = new Set()

export function apply(ctx) {
  ctx.on(
    'approval/request',
    async (req, next) => {
      let outcome
      try {
        outcome = await next()
      } catch {
        outcome = 'unavailable'
      }
      if (outcome === 'rejected' || outcome === 'cancelled') {
        rejected.add(req.agent.id)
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
