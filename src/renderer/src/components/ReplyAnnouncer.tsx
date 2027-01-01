import { useReplyAnnouncer } from '../state/replyAnnouncer'

/** The chat's one line for a screen reader, beside a transcript that says nothing itself (state/replyAnnouncer.ts). Drawn from the start, so its first words are heard. */
export function ReplyAnnouncer(props: Parameters<typeof useReplyAnnouncer>[0]) {
  const said = useReplyAnnouncer(props)
  return (
    <div className="sr-only" role="status" data-reply-announcer>
      {/* A new element each time: the same words said twice are two lines. */}
      {said.text ? <span key={said.n}>{said.text}</span> : null}
    </div>
  )
}
