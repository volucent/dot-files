const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" })
const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" })

type Message = { type: string; time?: { created?: number }; content?: { type: string }[] }

export function messageStamp(msg: Message | undefined, now = new Date()) {
  if (!msg?.time?.created || !Number.isFinite(msg.time.created)) return
  const user = msg.type === "user"
  if (!user && (msg.type !== "assistant" || !msg.content?.some(part => part.type === "text"))) return
  // Prompts have bottom padding; replies have a gap before the model footer.
  return { content: messageTime(msg.time.created, now), bottom: user ? 0 : -1 }
}

export function messageTime(ms: number, now = new Date()) {
  const at = new Date(ms)
  const time = clock.format(at)
  if (at.toDateString() === now.toDateString()) return time
  const year = at.getFullYear() === now.getFullYear() ? "" : ` ${at.getFullYear()}`
  return `${date.format(at)}${year} ${time}`
}
