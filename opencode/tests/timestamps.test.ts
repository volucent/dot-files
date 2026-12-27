import { expect, test } from "bun:test"
import { messageStamp, messageTime } from "../plugins/workbench/timestamps"

const now = new Date(2026, 11, 25, 14, 30)
const time = { created: new Date(2026, 11, 25, 9, 5).getTime() }

test("timestamps use local time and add dates only when needed", () => {
  expect(messageTime(time.created, now)).toBe("09:05")
  expect(messageTime(new Date(2026, 11, 24, 23, 40).getTime(), now)).toBe("Dec 24 23:40")
  expect(messageTime(new Date(2025, 11, 24, 0, 4).getTime(), now)).toBe("Dec 24 2025 00:04")
})

test("stamp prompts and text replies, skipping tools and unloaded messages", () => {
  expect(messageStamp({ type: "user", time }, now)).toEqual({ content: "09:05", bottom: 0 })
  const reply = { type: "assistant", time, content: [{ type: "text" }] }
  expect(messageStamp(reply, now)).toEqual({ content: "09:05", bottom: -1 })
  expect(messageStamp({ ...reply, content: [{ type: "tool" }] }, now)).toBeUndefined()
  expect(messageStamp(undefined, now)).toBeUndefined()
})
