-- Expected net balances by account for every payment, in USD cents.
with p as (
  select id,status,usd,body::jsonb b,
    (body::jsonb->>'Interchange')::bigint i,(body::jsonb->>'Fee')::bigint f
  from payments
), actual as (
  select id,account,sum(delta) amount from p
  cross join lateral jsonb_array_elements(nullif(b->'Journal','null'::jsonb)) j
  cross join lateral (values (j->>'Debit',(j->>'Cents')::bigint),
                              (j->>'Credit',-(j->>'Cents')::bigint)) v(account,delta)
  group by id,account
), expected as (
  select id,account,amount from p cross join lateral (values
    ('Cardholder receivable',usd),('Issuer interchange',-i),('Network revenue',-f),
    (case when status='Settled' then 'Settlement cash' else 'Acquirer payable' end,i+f-usd)
  ) v(account,amount) where status in ('Cleared','Settled')
)
select (select count(*) from p) payments, count(*) inconsistent_account_balances
from actual full join expected using (id,account)
where coalesce(actual.amount,0)<>coalesce(expected.amount,0);

with actual as (
 select card,sum(usd) used from payments
 where status in ('Authorized','Captured','Cleared','Settled') group by card
)
select count(*) inconsistent_exposures from exposure full join actual using(card)
where exposure.used is distinct from coalesce(actual.used,0)
or exposure.used>case when card='9000' then 10000000000 else 500000 end;
