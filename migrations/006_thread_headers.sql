-- Threading headers kept from inbound/outbound mail so conversations can be grouped later.
ALTER TABLE messages ADD COLUMN in_reply_to TEXT;
ALTER TABLE messages ADD COLUMN references_header TEXT;
