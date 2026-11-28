alter table public.bookings add constraint bookings_conversation_context_key
  unique (id, dish_id, buyer_id, seller_id);

create table public.conversations (
  id text primary key default ('conv-' || gen_random_uuid()::text) check (btrim(id) <> ''),
  dish_id text not null,
  booking_id text unique,
  buyer_id uuid not null references auth.users(id) on delete restrict,
  seller_id uuid not null,
  created_at timestamptz check (isfinite(created_at)),
  updated_at timestamptz check (isfinite(updated_at)),
  check (buyer_id <> seller_id),
  foreign key (dish_id, seller_id) references public.dishes (id, owner_id) on delete restrict,
  foreign key (booking_id, dish_id, buyer_id, seller_id)
    references public.bookings (id, dish_id, buyer_id, seller_id) on delete restrict
);

create unique index conversations_dish_buyer_key on public.conversations (dish_id, buyer_id)
  where booking_id is null;
create index conversations_buyer_activity_idx on public.conversations (buyer_id, updated_at desc nulls last, id);
create index conversations_seller_activity_idx on public.conversations (seller_id, updated_at desc nulls last, id);
create index conversations_dish_idx on public.conversations (dish_id, seller_id);

create function private.trim_message_body(p_body text)
returns text
language sql immutable strict set search_path = ''
as $$
  -- Match the whitespace stripped by the existing JavaScript message input.
  select btrim(p_body, U&' \0009\000A\000B\000C\000D\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
$$;

create table public.messages (
  id text primary key default ('msg-' || gen_random_uuid()::text) check (btrim(id) <> ''),
  conversation_id text not null references public.conversations(id) on delete restrict,
  sender_id uuid not null references auth.users(id) on delete restrict,
  recipient_id uuid not null references auth.users(id) on delete restrict,
  sender_name text not null,
  recipient_name text not null,
  body text not null check (
    private.trim_message_body(body) <> '' and char_length(body) + regexp_count(body, U&'[\+010000-\+10FFFF]') <= 1000
  ),
  request_id uuid,
  created_at timestamptz not null default now() check (isfinite(created_at)),
  updated_at timestamptz not null default now() check (isfinite(updated_at)),
  is_read boolean default false,
  read_at timestamptz check (read_at is null or (is_read is true and isfinite(read_at) and read_at >= created_at)),
  check (request_id is null or is_read is not null),
  check (sender_id <> recipient_id),
  unique (sender_id, request_id)
);

comment on column public.messages.is_read is 'NULL denotes unknown historical state. New sends start unread.';

create index messages_conversation_history_idx on public.messages (conversation_id, created_at, id);
create index messages_unread_recipient_idx on public.messages (recipient_id, conversation_id)
  where not is_read;

create table public.notifications (
  id text primary key default ('notice-' || gen_random_uuid()::text) check (btrim(id) <> ''),
  recipient_id uuid not null references auth.users(id) on delete restrict,
  kind text not null check (kind in (
    'booking_created', 'booking_cancelled', 'booking_received', 'message_received',
    'dish_approved', 'dish_rejected', 'dish_expiring', 'review', 'legacy'
  )),
  event_key text not null check (btrim(event_key) <> ''),
  title text not null,
  body text not null,
  dish_id text references public.dishes(id) on delete restrict,
  booking_id text references public.bookings(id) on delete restrict,
  conversation_id text references public.conversations(id) on delete restrict,
  message_id text references public.messages(id) on delete restrict,
  dish_title text,
  booking_reference text,
  created_at timestamptz not null default now() check (isfinite(created_at)),
  updated_at timestamptz not null default now() check (isfinite(updated_at)),
  is_read boolean not null default false,
  read_at timestamptz check (read_at is null or (is_read and isfinite(read_at) and read_at >= created_at)),
  unique (recipient_id, event_key),
  check (kind not in ('booking_created', 'booking_cancelled', 'booking_received', 'review')
    or (booking_id is not null and dish_id is not null)),
  check (kind <> 'message_received' or (conversation_id is not null and message_id is not null and dish_id is not null)),
  check (kind not in ('dish_approved', 'dish_rejected', 'dish_expiring') or dish_id is not null)
);

create index notifications_recipient_history_idx on public.notifications (recipient_id, created_at desc, id);
create index notifications_unread_recipient_idx on public.notifications (recipient_id) where not is_read;

alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.notifications enable row level security;
revoke all on table public.conversations, public.messages, public.notifications from public, anon, authenticated, service_role;
grant select on table public.conversations, public.messages, public.notifications to authenticated;

create policy conversations_participants_read on public.conversations for select to authenticated
  using ((select auth.uid()) in (buyer_id, seller_id));
create policy messages_participants_read on public.messages for select to authenticated
  using ((select auth.uid()) in (sender_id, recipient_id));
create policy notifications_owner_read on public.notifications for select to authenticated
  using (recipient_id = (select auth.uid()));

create function private.verify_message_participants()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.conversations as thread
    where thread.id = new.conversation_id
      and new.sender_id in (thread.buyer_id, thread.seller_id)
      and new.recipient_id in (thread.buyer_id, thread.seller_id)
  ) then
    raise exception 'Message participants do not belong to the conversation' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger messages_verify_participants
  before insert or update of conversation_id, sender_id, recipient_id on public.messages
  for each row execute function private.verify_message_participants();

create function private.open_conversation(p_booking_id text, p_dish_id text, p_peer_id uuid)
returns public.conversations
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  booking public.bookings;
  thread public.conversations;
  opened_at timestamptz;
begin
  if actor is null then raise exception 'Conversation is unavailable' using errcode = '42501'; end if;
  if p_booking_id is not null and p_dish_id is null and p_peer_id is null then
    select row.* into booking from public.bookings as row where row.id = p_booking_id
      and actor in (row.buyer_id, row.seller_id);
    if not found then raise exception 'Conversation is unavailable' using errcode = '42501'; end if;
    insert into public.conversations (dish_id, booking_id, buyer_id, seller_id, created_at, updated_at)
    values (booking.dish_id, booking.id, booking.buyer_id, booking.seller_id, booking.created_at, booking.created_at)
    on conflict (booking_id) do nothing;
    select row.* into strict thread from public.conversations as row where row.booking_id = booking.id;
    return thread;
  end if;
  if p_booking_id is not null or p_dish_id is null or p_peer_id is null then
    raise exception 'Choose a booking or a dish and peer' using errcode = '22023';
  end if;
  if actor = p_peer_id then raise exception 'Conversation is unavailable' using errcode = '42501'; end if;

  select row.* into thread from public.conversations as row where row.dish_id = p_dish_id and row.booking_id is null
    and ((row.buyer_id = actor and row.seller_id = p_peer_id) or (row.buyer_id = p_peer_id and row.seller_id = actor));
  if found then return thread; end if;

  -- The dish details UI lets a buyer contact the actual cook. A cook can reopen an existing thread.
  if private.read_my_role() is distinct from 'buyer' then
    raise exception 'Conversation is unavailable' using errcode = '42501';
  end if;
  perform 1 from public.dishes as dish join private.user_roles as roles on roles.user_id = dish.owner_id
  where dish.id = p_dish_id and dish.owner_id = p_peer_id and roles.role = 'cook'
    and dish.status = 'published' and dish.deleted_at is null and dish.portions_available > 0
    and dish.expires_at > clock_timestamp()
  for share of dish;
  if not found then raise exception 'Conversation is unavailable' using errcode = '42501'; end if;
  opened_at := clock_timestamp();
  insert into public.conversations (dish_id, buyer_id, seller_id, created_at, updated_at)
  values (p_dish_id, actor, p_peer_id, opened_at, opened_at)
  on conflict (dish_id, buyer_id) where booking_id is null do nothing;
  select row.* into strict thread from public.conversations as row
  where row.dish_id = p_dish_id and row.buyer_id = actor and row.seller_id = p_peer_id and row.booking_id is null;
  return thread;
end;
$$;

create function private.send_message(p_conversation_id text, p_body text, p_request_id uuid)
returns public.messages
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  body_text text := private.trim_message_body(p_body);
  thread public.conversations;
  peer uuid;
  sent_at timestamptz;
  message public.messages;
begin
  if actor is null then raise exception 'Conversation is unavailable' using errcode = '42501'; end if;
  select row.* into thread from public.conversations as row where row.id = p_conversation_id
    and actor in (row.buyer_id, row.seller_id)
  for update;
  if not found then raise exception 'Conversation is unavailable' using errcode = '42501'; end if;
  if p_request_id is null or coalesce(body_text, '') = '' then
    raise exception 'A nonempty message and request UUID are required' using errcode = '22023';
  end if;
  peer := case when thread.buyer_id = actor then thread.seller_id else thread.buyer_id end;
  sent_at := clock_timestamp();
  insert into public.messages (
    conversation_id, sender_id, recipient_id, sender_name, recipient_name, body, request_id, created_at, updated_at
  )
  select thread.id, actor, peer, sender.display_name, recipient.display_name, body_text, p_request_id, sent_at, sent_at
  from public.profiles as sender cross join public.profiles as recipient
  where sender.id = actor and recipient.id = peer
  on conflict (sender_id, request_id) do nothing
  returning * into message;
  if found then return message; end if;

  select row.* into message from public.messages as row where row.sender_id = actor and row.request_id = p_request_id;
  if not found then raise exception 'Message could not be created' using errcode = '23514'; end if;
  if message.conversation_id <> p_conversation_id or message.body <> body_text then
    raise exception 'Request UUID is already used for a different message' using errcode = '22023';
  end if;
  return message;
end;
$$;

create function private.mark_messages_read(p_conversation_id text)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  marked_at timestamptz;
  marked integer;
begin
  perform 1 from public.conversations as row where row.id = p_conversation_id
    and actor in (row.buyer_id, row.seller_id) for update;
  if not found then raise exception 'Conversation is unavailable' using errcode = '42501'; end if;
  marked_at := clock_timestamp();
  update public.messages set is_read = true, read_at = greatest(marked_at, created_at),
    updated_at = greatest(marked_at, created_at)
  where conversation_id = p_conversation_id and recipient_id = actor and is_read is distinct from true;
  get diagnostics marked = row_count;
  return marked;
end;
$$;

create function private.mark_notifications_read(p_notification_id text)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  marked_at timestamptz := clock_timestamp();
  marked integer;
begin
  if actor is null then raise exception 'Notifications are unavailable' using errcode = '42501'; end if;
  update public.notifications set is_read = true, read_at = greatest(marked_at, created_at),
    updated_at = greatest(marked_at, created_at)
  where recipient_id = actor and not is_read and (p_notification_id is null or id = p_notification_id);
  get diagnostics marked = row_count;
  return marked;
end;
$$;

create function private.on_message_insert()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  update public.conversations set updated_at = greatest(updated_at, new.created_at) where id = new.conversation_id;
  -- Historical imports carry no new send request and preserve notifications separately.
  if new.request_id is not null then
    insert into public.notifications (
      recipient_id, kind, event_key, title, body, dish_id, booking_id, conversation_id, message_id,
      dish_title, booking_reference, created_at, updated_at
    )
    select new.recipient_id, 'message_received', 'message:' || new.id, 'Нове повідомлення',
      new.sender_name || ': ' || left(new.body, 100), thread.dish_id, thread.booking_id, thread.id, new.id,
      coalesce(booking.dish_title, dish.title), booking.reference, new.created_at, new.created_at
    from public.conversations as thread join public.dishes as dish on dish.id = thread.dish_id
    left join public.bookings as booking on booking.id = thread.booking_id
    where thread.id = new.conversation_id
    on conflict (recipient_id, event_key) do nothing;
  end if;
  return new;
end;
$$;

create trigger messages_on_insert after insert on public.messages
  for each row execute function private.on_message_insert();

create function private.on_booking_event()
returns trigger
language plpgsql set search_path = ''
as $$
declare
  thread_id text;
  event_at timestamptz;
  event_name text;
  event_key_text text;
  created_title text;
  comment_text text;
begin
  if tg_op = 'INSERT' then
    if new.request_id is null then return new; end if;
    insert into public.conversations (dish_id, booking_id, buyer_id, seller_id, created_at, updated_at)
    values (new.dish_id, new.id, new.buyer_id, new.seller_id, new.created_at, new.created_at)
    returning id into thread_id;
    event_at := new.created_at;
    event_name := 'created';
    created_title := 'Нове бронювання';
  elsif old.status is distinct from new.status and new.status in ('cancelled', 'received') then
    event_at := coalesce(new.cancelled_at, new.received_at, new.updated_at);
    event_name := new.status;
    created_title := case new.status when 'cancelled' then 'Бронювання скасовано' else 'Страву передано' end;
  else
    return new;
  end if;
  event_key_text := 'booking:' || new.id || ':' || event_name;
  insert into public.notifications (
    recipient_id, kind, event_key, title, body, dish_id, booking_id, dish_title, booking_reference, created_at, updated_at
  )
  select party.id, 'booking_' || event_name, event_key_text, party.title,
    case event_name
      when 'created' then case when party.id = new.buyer_id then 'Страву «' || new.dish_title || '» заброньовано.'
        else format('Для «%s» заброньовано %s порц.', new.dish_title, new.portions) end
      when 'cancelled' then 'Замовлення «' || new.dish_title || '» скасовано.'
      else 'Отримання «' || new.dish_title || '» підтверджено. Можна залишити відгук.'
    end,
    new.dish_id, new.id, new.dish_title, new.reference, event_at, event_at
  from (values
    (new.buyer_id, event_name <> 'cancelled', case when event_name = 'created' then 'Бронювання створено' else created_title end),
    (new.seller_id, event_name <> 'received', created_title)
  ) as party(id, notify, title)
  where party.notify
  on conflict (recipient_id, event_key) do nothing;

  comment_text := nullif(private.trim_message_body(new.seller_comment), '');
  if thread_id is not null and comment_text is not null then
    insert into public.messages (
      conversation_id, sender_id, recipient_id, sender_name, recipient_name, body, request_id, created_at, updated_at
    ) values (
      thread_id, new.buyer_id, new.seller_id, new.buyer_name, new.seller_name, comment_text,
      gen_random_uuid(), event_at, event_at
    );
  end if;
  return new;
end;
$$;

create trigger bookings_notify_event after insert or update of status on public.bookings
  for each row execute function private.on_booking_event();

-- Existing server bookings should have threads too, without sending retrospective notifications.
insert into public.conversations (dish_id, booking_id, buyer_id, seller_id, created_at, updated_at)
select dish_id, id, buyer_id, seller_id, created_at, created_at from public.bookings
on conflict (booking_id) do nothing;

create function private.on_dish_moderated()
returns trigger
language plpgsql set search_path = ''
as $$
declare
  event_kind text := case new.status when 'published' then 'dish_approved' else 'dish_rejected' end;
  event_at timestamptz := clock_timestamp();
begin
  insert into public.notifications (recipient_id, kind, event_key, title, body, dish_id, dish_title, created_at, updated_at)
  values (
    new.owner_id, event_kind, 'moderation:' || new.id || ':' || gen_random_uuid()::text,
    case new.status when 'published' then 'Оголошення схвалено' else 'Оголошення відхилено' end,
    case new.status when 'published' then 'Страву «' || new.title || '» опубліковано.'
      else 'Страву «' || new.title || '» відхилено: ' || new.moderation_reason end,
    new.id, new.title, event_at, event_at
  );
  return new;
end;
$$;

create trigger dishes_notify_moderation after update of status on public.dishes
  for each row when (old.status = 'pending' and new.status in ('published', 'rejected'))
  execute function private.on_dish_moderated();

create function private.refresh_expiration_notifications()
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  checked_at timestamptz := clock_timestamp();
  added integer;
begin
  if actor is null or private.read_my_role() is distinct from 'cook' then
    raise exception 'Expiration notifications are unavailable' using errcode = '42501';
  end if;
  insert into public.notifications (recipient_id, kind, event_key, title, body, dish_id, dish_title, created_at, updated_at)
  select actor, 'dish_expiring', 'expiration:' || dish.id || ':' || floor(extract(epoch from dish.expires_at) * 1000)::text,
    'Термін придатності', 'Для «' || dish.title || '» залишилося не більше 24 годин.',
    dish.id, dish.title, checked_at, checked_at
  from public.dishes as dish where dish.owner_id = actor and dish.deleted_at is null
    and dish.expires_at > checked_at and dish.expires_at <= checked_at + interval '24 hours'
  on conflict (recipient_id, event_key) do nothing;
  get diagnostics added = row_count;
  return added;
end;
$$;

create function public.open_conversation(p_booking_id text default null, p_dish_id text default null, p_peer_id uuid default null)
returns public.conversations
language sql security invoker set search_path = ''
as $$ select private.open_conversation(p_booking_id, p_dish_id, p_peer_id); $$;

create function public.send_message(p_conversation_id text, p_body text, p_request_id uuid)
returns public.messages
language sql security invoker set search_path = ''
as $$ select private.send_message(p_conversation_id, p_body, p_request_id); $$;

create function public.mark_messages_read(p_conversation_id text)
returns integer
language sql security invoker set search_path = ''
as $$ select private.mark_messages_read(p_conversation_id); $$;

create function public.unread_message_count(p_conversation_id text default null)
returns bigint
language sql stable security invoker set search_path = ''
as $$
  select count(*) from public.messages where recipient_id = (select auth.uid()) and not is_read
    and (p_conversation_id is null or conversation_id = p_conversation_id);
$$;

create function public.mark_notifications_read(p_notification_id text default null)
returns integer
language sql security invoker set search_path = ''
as $$ select private.mark_notifications_read(p_notification_id); $$;

create function public.unread_notification_count()
returns bigint
language sql stable security invoker set search_path = ''
as $$ select count(*) from public.notifications where recipient_id = (select auth.uid()) and not is_read; $$;

create function public.refresh_expiration_notifications()
returns integer
language sql security invoker set search_path = ''
as $$ select private.refresh_expiration_notifications(); $$;

revoke all on function private.trim_message_body(text), private.verify_message_participants(), private.on_message_insert(),
  private.on_booking_event(), private.on_dish_moderated(), private.open_conversation(text, text, uuid),
  private.send_message(text, text, uuid), private.mark_messages_read(text), private.mark_notifications_read(text),
  private.refresh_expiration_notifications(), public.open_conversation(text, text, uuid),
  public.send_message(text, text, uuid), public.mark_messages_read(text), public.unread_message_count(text),
  public.mark_notifications_read(text), public.unread_notification_count(), public.refresh_expiration_notifications()
  from public, anon, authenticated, service_role;
grant execute on function private.open_conversation(text, text, uuid), private.send_message(text, text, uuid),
  private.mark_messages_read(text), private.mark_notifications_read(text), private.refresh_expiration_notifications(),
  public.open_conversation(text, text, uuid), public.send_message(text, text, uuid), public.mark_messages_read(text),
  public.unread_message_count(text), public.mark_notifications_read(text), public.unread_notification_count(),
  public.refresh_expiration_notifications() to authenticated;
