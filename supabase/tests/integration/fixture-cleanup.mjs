// Run inside the fixture cleanup transaction, before deleting its bookings or dishes.
export function deleteMessagingFixtures(fixtureDishes) {
  return `do $cleanup_messaging$ begin
    if to_regclass('public.notifications') is not null then
      delete from public.notifications where dish_id in (${fixtureDishes});
      delete from public.messages where conversation_id in (
        select id from public.conversations where dish_id in (${fixtureDishes})
      );
      delete from public.conversations where dish_id in (${fixtureDishes});
    end if;
    if to_regclass('public.reviews') is not null then
      delete from public.reviews where dish_id in (${fixtureDishes});
      delete from public.moderation_decisions where dish_id in (${fixtureDishes});
    end if;
  end; $cleanup_messaging$;`;
}
