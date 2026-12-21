/* Shared by the sidebar, completion sounds and Hammerspoon. A timed run
   can be a repeating job, a batch of one-shot prompts, or both. Keep the
   last check-in in the run even after its companion jobs have finished. */
with timers as (
  select id, session_id, time_created, status, next_due_at, expires_at,
         json_extract(trigger, '$.type') as kind
  from automation
  where session_id is not null and (
    (json_extract(trigger, '$.type') in ('every', 'cron') and expires_at is not null)
    or (json_extract(trigger, '$.type') = 'at' and json_extract(action, '$.to.session') = session_id)
  )
)
select t.session_id as id,
       max(case when t.kind = 'at' then t.next_due_at else t.expires_at end) as until_ms,
       min(t.expires_at) as refresh_ms
from timers t
where t.status = 'active' and (t.expires_at is null or t.expires_at > unixepoch() * 1000)
  and (t.kind <> 'at' or (t.next_due_at is not null and exists (
    select 1 from timers sibling
    where sibling.session_id = t.session_id and sibling.id <> t.id
      and sibling.status in ('active', 'done')
      and abs(sibling.time_created - t.time_created) <= 60000
  )))
group by t.session_id
