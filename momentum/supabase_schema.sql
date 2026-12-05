-- Run once in Supabase > SQL Editor

create table if not exists momentum_runs (
  run_date date not null,
  universe text not null,
  as_of date,
  n_constituents int,
  n_ranked int,
  rebalance_applied boolean default false,
  notes jsonb,
  primary key (run_date, universe)
);

create table if not exists momentum_ranks (
  run_date date not null,
  universe text not null,
  symbol text not null,
  name text,
  industry text,
  rank int,
  ret_1y double precision,
  ret_6m double precision,
  ratio_1y double precision,
  ratio_6m double precision,
  z_1y double precision,
  z_6m double precision,
  z_avg double precision,
  last_price double precision,
  action text,
  flag text,
  primary key (run_date, universe, symbol)
);

create table if not exists momentum_state (
  universe text primary key,
  holdings jsonb not null default '[]'::jsonb,
  updated_at timestamptz default now()
);

-- Public read (for the journal app's Momentum tab); writes only via service_role key
alter table momentum_runs  enable row level security;
alter table momentum_ranks enable row level security;
alter table momentum_state enable row level security;

create policy "public read runs"  on momentum_runs  for select using (true);
create policy "public read ranks" on momentum_ranks for select using (true);
create policy "public read state" on momentum_state for select using (true);
