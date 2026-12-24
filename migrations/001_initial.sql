CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text UNIQUE,
    password_hash text,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE profiles (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    city text NOT NULL,
    diet text NOT NULL CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
    allergens text[] NOT NULL DEFAULT '{}',
    budget_paise integer NOT NULL CHECK (budget_paise > 0),
    address text NOT NULL,
    lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
    revision integer NOT NULL DEFAULT 0
);

CREATE TABLE tokens (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    kind text NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX tokens_user_idx ON tokens (user_id);
CREATE INDEX tokens_expiration_idx ON tokens (expires_at);

CREATE TABLE restaurants (
    id text PRIMARY KEY,
    name text NOT NULL,
    city text NOT NULL,
    cuisine text NOT NULL,
    description text NOT NULL DEFAULT '',
    lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
    rating double precision NOT NULL CHECK (rating BETWEEN 0 AND 5),
    open_hours text NOT NULL,
    is_open boolean NOT NULL,
    price_band smallint NOT NULL CHECK (price_band BETWEEN 1 AND 4)
);
CREATE INDEX restaurants_city_idx ON restaurants (city);

CREATE TABLE dishes (
    id text PRIMARY KEY,
    restaurant_id text NOT NULL REFERENCES restaurants,
    name text NOT NULL,
    veg_type text NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
    jain_friendly boolean NOT NULL,
    spice_level smallint NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
    allergens text[] NOT NULL,
    price_paise integer NOT NULL CHECK (price_paise > 0),
    prep_minutes smallint NOT NULL CHECK (prep_minutes >= 0),
    rating double precision NOT NULL CHECK (rating BETWEEN 0 AND 5)
);
CREATE INDEX dishes_restaurant_idx ON dishes (restaurant_id);

CREATE TABLE carts (
    user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE,
    revision integer NOT NULL DEFAULT 0,
    restrictions jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE cart_items (
    user_id uuid NOT NULL REFERENCES carts ON DELETE CASCADE,
    dish_id text NOT NULL REFERENCES dishes,
    quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 99),
    PRIMARY KEY (user_id, dish_id)
);

CREATE TABLE previews (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    profile_revision integer NOT NULL,
    cart_revision integer NOT NULL,
    snapshot jsonb NOT NULL,
    expires_at timestamptz NOT NULL,
    requires_second_confirmation boolean NOT NULL,
    consumed_at timestamptz
);
CREATE INDEX previews_user_idx ON previews (user_id, cart_revision);
CREATE INDEX previews_expiration_idx ON previews (expires_at);

CREATE TABLE orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
    preview_id uuid UNIQUE NOT NULL REFERENCES previews,
    snapshot jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    stage_seconds double precision NOT NULL CHECK (stage_seconds > 0),
    status text NOT NULL DEFAULT 'PLACED'
      CHECK (status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
    cancelled_at timestamptz,
    CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL))
);
CREATE INDEX orders_user_idx ON orders (user_id, created_at DESC);
