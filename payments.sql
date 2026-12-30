-- Switch writers together. Preserve unsent rows from the original schema.
create table if not exists payments(id text primary key,card text,status text,usd bigint,at bigint,body text);
create index if not exists recent on payments(at desc);
create table if not exists events(id bigserial primary key,token text unique,request text,body text);
create table if not exists outbox(id bigint primary key)
  with (autovacuum_vacuum_scale_factor=0,autovacuum_vacuum_threshold=2000);
do $$
begin
  if exists (select from pg_attribute where attrelid='events'::regclass and attname='sent' and not attisdropped) then
    lock table events in access exclusive mode;
    insert into outbox select id from events where not sent on conflict do nothing;
    alter table events drop column sent;
  end if;
end $$;
create table if not exists exposure(card text primary key,used bigint not null check(used>=0));
insert into exposure
select c.card,coalesce(sum(p.usd),0) from (values ('4242'),('8156'),('9000')) c(card)
left join payments p on p.card=c.card and p.status in ('Authorized','Captured','Cleared','Settled')
where not exists(select 1 from exposure e where e.card=c.card)
group by c.card on conflict do nothing;

-- Lifecycle and journal calculation stay in Go. Compare the observed state
-- under the write lock so a competing transition cannot post twice.
create or replace function apply_payment(
  k text, req text, pid text, card_no text, amount bigint, stamp bigint,
  prior text, next_state text, payload text, declined text, credit bigint, problem text
) returns text language plpgsql as $$
declare saved events%rowtype; eid bigint;
begin
  -- Called only through apply_changes, which locks the complete key set first.
  select * into saved from events where token=k;
  if found then
    if saved.request<>req then return 'Key reused with different request'; end if;
    return saved.body;
  end if;
  if problem<>'' then return problem; end if;
  if prior='' then
    if next_state='Authorized' then
      update exposure set used=used+amount where card=card_no and used<=credit-amount;
      if not found then
        next_state:='Declined';
        payload:=declined;
      end if;
    end if;
    insert into payments values(pid,card_no,next_state,amount,stamp,payload);
  else
    update payments set status=next_state,body=payload where id=pid and status=prior;
    if not found then return 'Invalid transition. Refresh the payment.'; end if;
    if next_state in ('Reversed','Refunded','Chargeback') then
      update exposure set used=used-amount where card=card_no;
      if not found then raise exception 'missing card'; end if;
    end if;
  end if;
  insert into events(token,request,body) values(k,req,payload) returning id into eid;
  insert into outbox values(eid);
  return payload;
end $$;

create table if not exists consumer_inbox(event_id bigint primary key);
create table if not exists status_totals(status text primary key, event_count bigint not null, usd_cents bigint not null);
create table if not exists consumer_cursor(partition_id integer primary key, next_offset bigint not null, duplicates bigint not null);
insert into consumer_cursor values (0,0,0) on conflict do nothing;

create table if not exists simulation(singleton boolean primary key check(singleton),live boolean not null);

-- Cache the batch plan per session. Lock the entire set in a consistent
-- order, including when a worker handoff overlaps fallback API writes.
create or replace function apply_changes(jsonb) returns table(batch_position bigint, result text)
language plpgsql as $$
begin
 return query with items as materialized (
 select x,ord from jsonb_array_elements($1::jsonb) with ordinality as j(x,ord)
 ), locks as materialized (
 select pg_advisory_xact_lock(k) from (
 select hashtextextended(x->>'Key',0) k from items
 union select hashtextextended(x->>'Card',1) from items order by 1
 ) keys
 )
 select ord, apply_payment(x->>'Key',x->>'Req',x->>'ID',x->>'Card',
 (x->>'Amount')::bigint,(x->>'At')::bigint,x->>'Prior',x->>'Status',
 x->>'Payload',x->>'Declined',(x->>'Limit')::bigint,x->>'Problem')
 from items where (select count(*) from locks)>0 order by ord;
end $$;
