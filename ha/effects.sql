-- Rebuild the downstream projection independently from the original event log.
with expected as (
 select body::jsonb->>'Status' status, count(*) n, sum((body::jsonb->>'USD')::bigint) cents
 from events group by 1
), mismatches as (
 select count(*) n from expected full join status_totals using(status)
 where (n,cents) is distinct from (event_count,usd_cents)
), membership as (
 select count(e.id) originals,count(i.event_id) receipts,
        count(*) filter(where e.id is null or i.event_id is null) missing
 from events e full join consumer_inbox i on e.id=i.event_id
)
select originals,receipts,next_offset,duplicates,missing+n
from membership,mismatches,consumer_cursor where partition_id=0;
