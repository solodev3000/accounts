-- Closes an account takeover in the browser hand-off.
--
-- redirect_uris entries ending in '*' were compared as plain text prefixes, so the entry
-- 'http://127.0.0.1:*' also let through 'http://127.0.0.1:1@evil.com/': everything before the
-- '@' is a user name to a browser, and the one-time code went to evil.com.
--
-- A '*' may now only stand for one of two things, and never for any part of the host:
--   'http://127.0.0.1:*'          a port number, then optionally a path
--   'https://play.example.com/*'  the rest of the address after the host's '/'
-- An entry with its '*' anywhere else (such as 'https://example.com*') matches nothing.
create or replace function public.redirect_allowed(p_product text, p_redirect_uri text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.products p, unnest(p.redirect_uris) as allowed
    where p.id = p_product
      and (
        allowed = p_redirect_uri
        or (right(allowed, 1) = '*'
            and left(p_redirect_uri, char_length(allowed) - 1) = left(allowed, char_length(allowed) - 1)
            and case
                  when allowed ~ '^[a-z][a-z0-9+.-]*://[^/?#@\\:]+:\*$'
                    then substr(p_redirect_uri, char_length(allowed)) ~ '^[0-9]{1,5}(/.*)?$'
                  else allowed ~ '^[a-z][a-z0-9+.-]*://[^/?#@\\]+/.*\*$'
                end)
      )
  );
$$;

-- Codes already handed out under the old check.
delete from public.auth_handoffs where used_at is null;
