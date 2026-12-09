-- Every token refresh and logout finds its account by refresh token, which no
-- index covered, so each one read the whole auth table. A token is a JWT
-- signed for one user, so no two accounts can hold the same one.
CREATE UNIQUE INDEX auth_refresh_token_key ON public.auth (refresh_token);
