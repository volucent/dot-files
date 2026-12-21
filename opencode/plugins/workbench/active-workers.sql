/* Recent needs running counts, not lifetime totals. Walk upwards only from
   active descendants. UNION deduplicates queued work; UNION ALL preserves a
   separate contribution from each worker when their paths converge. */
with recursive active(id) as (
  select id from session_v2
  /* Session IDs are nonempty strings. A range lets SQLite skip roots via
     the parent index, unlike IS NOT NULL plus the activity predicate. */
  where parent_id > '' and coalesce(time_busy, 0) > coalesce(time_idle, 0)
  union select session_id from session_inbox
), ancestors(id, parent_id, running) as (
  select s.id, s.parent_id, s.parent_id is not null
  from active a join session_v2 s on s.id = a.id
  where s.time_archived is null and (s.parent_id is not null or exists (
    select 1 from session_v2 child where child.parent_id = s.id and child.time_archived is null
  ))
  union all
  select s.id, s.parent_id, a.running
  from ancestors a join session_v2 s on s.id = a.parent_id
  where s.time_archived is null
)
select id, sum(running) as running, max(not running) as queued
from ancestors where parent_id is null group by id
