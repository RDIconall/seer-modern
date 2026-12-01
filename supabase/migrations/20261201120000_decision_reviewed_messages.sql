-- The messages a decision actually covered. A delete token names a decision;
-- a sweep may only trash the conversation while every stored message on it is
-- one that decision read. A reply that arrives afterward is not in this list,
-- so the token stops clearing the thread until a new read covers it.
--
-- Null means nothing is known to have been reviewed, and clears nothing.
alter table seer.conversation_decisions
  add column if not exists reviewed_message_ids text[];

-- Existing current decisions were made over the messages stored by then.
update seer.conversation_decisions d
   set reviewed_message_ids = coalesce((
         select array_agg(m.provider_message_id order by m.provider_message_id)
           from seer.messages m
          where m.conversation_id = d.conversation_id
            and m.account_id = d.account_id
            and m.created_at <= d.decided_at
       ), '{}'::text[])
 where d.is_current
   and d.reviewed_message_ids is null;
