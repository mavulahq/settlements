DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'settlements_app') THEN
    CREATE ROLE settlements_app LOGIN;
  END IF;
  ALTER ROLE settlements_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
END
$$;

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO settlements_app', current_database());
END
$$;
