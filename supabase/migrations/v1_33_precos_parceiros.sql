-- 1.33: preço do site (promoção e cadeiras) e contratos dos clientes parceiros (só admin)
alter table config_sistema
  add column if not exists preco_de numeric,
  add column if not exists promo_texto text,
  add column if not exists preco_cadeira numeric not null default 0,
  add column if not exists cadeiras_incluidas int not null default 1;

create table if not exists contratos (
  barbearia_id uuid primary key references barbearias(id) on delete cascade,
  cadeiras int not null default 1 check (cadeiras between 1 and 50),
  preco_proprio boolean not null default false,
  contato_nome text,
  contato_fone text,
  inicio date,
  obs text,
  atualizado_em timestamptz not null default now()
);
alter table contratos enable row level security;
revoke all on contratos from anon;
grant select, insert, update on contratos to authenticated;
create policy contratos_admin on contratos for all to authenticated
  using ((select sou_admin())) with check ((select sou_admin()));

insert into contratos (barbearia_id, contato_fone, inicio)
select id, whatsapp, criado_em::date from barbearias on conflict do nothing;
