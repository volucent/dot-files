/* Count each non-archived descendant once, under the top-level conversation.
   A queued prompt counts as work, but an empty child that never ran does not. */
with recursive family(root, id, active) as (
  /* Seed only conversations with children. The parent_id index skips roots
     without walking the entire history on each sidebar refresh. */
  select r.id, r.id, 0
  from (select distinct parent_id from session_v2 where parent_id is not null) parents
  cross join session_v2 r on r.id = parents.parent_id
  where r.parent_id is null and r.time_archived is null
  union all
  select f.root, s.id, coalesce(s.time_busy, 0) > coalesce(s.time_idle, 0)
    or exists (select 1 from session_inbox where session_id = s.id)
  from family f join session_v2 s on s.parent_id = f.id
  where s.time_archived is null
)
select root as id, count(*) as total, sum(active) as running,
       exists (select 1 from session_inbox where session_id = root) as queued
from family where id <> root group by root
