import { Plugin } from "@opencode/plugin/tui"
import type { AttentionSoundName } from "@opencode/plugin/tui/context"
import { iterationUntil } from "../plugins/workbench/db"

// Replaces opencode.notifications (OpenCode 2.5.1). The built-in plugin has
// global switches only. Hive runs each internal handoff in a root session.
export default Plugin.define({
  id: "quiet-hive",
  setup(ctx) {
    const finished = new Set<string>()
    const forms = new Set<string>()
    const permissions = new Set<string>()
    const sessions = ctx.data.session

    function alert(id: string | undefined, message: string, name: AttentionSoundName, title?: string) {
      const session = id ? sessions.get(id) : undefined
      void ctx.attention.notify({
        title: title ?? session?.title,
        message,
        sound: { name, when: "always" },
        notification: session?.parentID !== undefined ? false : { when: "blurred" },
      })
    }

    function complete(id: string) {
      if (id.startsWith("ses_hive_") || finished.has(id)) return
      finished.add(id)
      try {
        if (iterationUntil(id)) return
      } catch {
        // Keep normal alerts if the local schedule cannot be read.
      }
      alert(id, "Session done", sessions.get(id)?.parentID ? "subagent_done" : "done")
    }

    const off = [
      ctx.data.on("session.execution.started", ({ data }) => finished.delete(data.sessionID)),
      ctx.data.on("session.execution.interrupted", ({ data }) => complete(data.sessionID)),
      ctx.data.on("session.execution.succeeded", ({ data }) => {
        const id = data.sessionID
        if (id.startsWith("ses_hive_")) return
        if (!sessions.get(id)?.parentID && sessions.family(id).some(child =>
          sessions.get(child)?.parentID === id && sessions.status(child) === "running"
        )) return
        complete(id)
      }),
      ctx.data.on("session.execution.failed", ({ data }) => {
        const { sessionID, error } = data
        if (finished.has(sessionID)) return
        finished.add(sessionID)
        if (["provider.free-limit", "provider.go-limit", "provider.go-access"].includes(error.type)) return
        alert(sessionID, error.message, "error")
        ctx.ui.toast.show({ sessionID, title: "Session failed", message: error.message, variant: "error" })
      }),
      ctx.data.on("form.created", ({ data: { form } }) => {
        if (forms.has(form.id)) return
        forms.add(form.id)
        alert(form.sessionID, "Input needs response", "question", form.title)
      }),
      ctx.data.on("form.replied", ({ data }) => forms.delete(data.id)),
      ctx.data.on("form.cancelled", ({ data }) => forms.delete(data.id)),
      ctx.data.on("permission.asked", ({ data }) => {
        if (permissions.has(data.id)) return
        permissions.add(data.id)
        alert(data.sessionID, "Permission needs input", "permission")
      }),
      ctx.data.on("permission.replied", ({ data }) => permissions.delete(data.requestID)),
    ]
    return () => off.forEach(dispose => dispose())
  },
})
