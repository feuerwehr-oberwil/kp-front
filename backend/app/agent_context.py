"""Which agent key is behind the current request (auth/agent_keys sets it for every request).

Its own module because the writers that record the name – config_history, credentials – are imported
by the auth code that knows it."""

import contextvars

#: The key's name; None for a person. A change stored with it says which tool made it.
current_agent: contextvars.ContextVar[str | None] = contextvars.ContextVar("current_agent", default=None)
