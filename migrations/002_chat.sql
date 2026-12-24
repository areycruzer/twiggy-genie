CREATE TABLE conversations (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    pending jsonb,
    active_turn uuid,
    active_until timestamptz,
    previous_query jsonb
);

CREATE TABLE chat_messages (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('user', 'assistant')),
    text text NOT NULL CHECK (length(text) <= 10000),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_messages_user_idx ON chat_messages (user_id, id DESC);
